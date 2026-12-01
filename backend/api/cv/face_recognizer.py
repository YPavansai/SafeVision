import hashlib
import logging
import math
import os
import threading

import cv2
import numpy as np

logger = logging.getLogger('safevision.face')

_MODELS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models')
_YUNET_PATH = os.path.join(_MODELS_DIR, 'face_detection_yunet_2023mar.onnx')
_ARCFACE_PATH = os.path.join(_MODELS_DIR, 'w600k_mbf.onnx')

# Canonical 5-point ArcFace alignment reference coordinates on 112x112 crop
_ARCFACE_REF_POINTS = np.array([
    [38.2946, 51.6963],  # Right eye
    [73.5318, 51.5014],  # Left eye
    [56.0252, 71.7366],  # Nose tip
    [41.5493, 92.3655],  # Right mouth corner
    [70.7299, 92.2041],  # Left mouth corner
], dtype=np.float32)


class ArcFaceRecognizer:
    """
    SafeVision Biometric Face Detection, Alignment, Quality & Recognition Engine.

    Pipeline Architecture:
      1. Detection  : OpenCV YuNet CNN (`face_detection_yunet_2023mar.onnx`)
                      across multi-scale frames (640px & 320px), gamma-boosted
                      low-light pass, and +/-15 deg tilt fallback, outputting
                      bounding boxes + 5 facial landmarks.
      2. Alignment  : 5-point facial landmark similarity transform onto ArcFace's
                      canonical 112x112 face coordinate grid.
      3. Embedding  : InsightFace ArcFace MobileFaceNet (`w600k_mbf.onnx`)
                      producing L2-normalized 512-d facial identity vectors.
      4. Matching   : Thread-safe cosine similarity against active worker templates
                      with calibrated threshold (55%) and top-2 margin verification.
    """

    EMBEDDING_DIM = 512
    DEFAULT_THRESHOLD = 55.0
    MIN_MARGIN = 5.0
    MODEL_LABEL = 'YuNet + InsightFace ArcFace (w600k_mbf)'

    def __init__(self, yunet_path=None, arcface_path=None):
        self.yunet_path = yunet_path or _YUNET_PATH
        self.arcface_path = arcface_path or _ARCFACE_PATH
        self._detector_lock = threading.Lock()
        self._encoder_lock = threading.Lock()

        self.yunet = None
        self.arcface_net = None
        self.face_cascades = []
        self.eye_cascade = None
        self.init_errors = []

        self._init_neural_models()
        self._init_fallback_cascades()

    def _init_neural_models(self):
        if os.path.exists(self.yunet_path):
            try:
                self.yunet = cv2.FaceDetectorYN_create(
                    self.yunet_path, '', (320, 320), 0.48, 0.3, 5000
                )
                logger.info("Initialized YuNet face detector: %s", self.yunet_path)
            except Exception as exc:
                msg = f"YuNet detector load failed: {exc}"
                self.init_errors.append(msg)
                logger.error(msg)
        else:
            msg = f"YuNet model weights missing at {self.yunet_path}"
            self.init_errors.append(msg)
            logger.error(msg)

        if os.path.exists(self.arcface_path):
            try:
                self.arcface_net = cv2.dnn.readNetFromONNX(self.arcface_path)
                logger.info("Initialized InsightFace ArcFace ONNX encoder: %s", self.arcface_path)
            except Exception as exc:
                msg = f"ArcFace ONNX load failed: {exc}"
                self.init_errors.append(msg)
                logger.error(msg)
        else:
            msg = f"ArcFace model weights missing at {self.arcface_path}"
            self.init_errors.append(msg)
            logger.error(msg)

    def _init_fallback_cascades(self):
        try:
            if hasattr(cv2, 'CascadeClassifier') and hasattr(cv2, 'data'):
                for fname in ('haarcascade_frontalface_default.xml', 'haarcascade_frontalface_alt2.xml'):
                    cpath = os.path.join(cv2.data.haarcascades, fname)
                    if os.path.exists(cpath):
                        clf = cv2.CascadeClassifier(cpath)
                        if not clf.empty():
                            self.face_cascades.append(clf)
                for eye_fname in ('haarcascade_eye_tree_eyeglasses.xml', 'haarcascade_eye.xml'):
                    epath = os.path.join(cv2.data.haarcascades, eye_fname)
                    if os.path.exists(epath):
                        eclf = cv2.CascadeClassifier(epath)
                        if not eclf.empty():
                            self.eye_cascade = eclf
                            break
        except Exception as exc:
            logger.warning("Optional Haar cascade init warning: %s", exc)

    def get_model_status(self):
        return {
            'model_name': self.MODEL_LABEL,
            'detector_loaded': self.yunet is not None,
            'arcface_loaded': self.arcface_net is not None,
            'embedding_dim': self.EMBEDDING_DIM,
            'default_threshold': self.DEFAULT_THRESHOLD,
            'init_errors': list(self.init_errors),
        }

    @staticmethod
    def _apply_gamma_bgr(bgr_img, gamma=1.6):
        inv_gamma = 1.0 / max(0.2, float(gamma))
        table = np.array([((i / 255.0) ** inv_gamma) * 255 for i in range(256)], dtype=np.uint8)
        return cv2.LUT(bgr_img, table)

    def _run_yunet_on_image(self, bgr_img):
        """Executes thread-safe multi-scale YuNet inference on a BGR image."""
        if self.yunet is None or bgr_img is None or bgr_img.size == 0:
            return []

        orig_h, orig_w = bgr_img.shape[:2]
        if orig_h < 20 or orig_w < 20:
            return []

        scales_to_try = [640.0, 320.0]
        if max(orig_h, orig_w) > 700:
            scales_to_try.append(960.0)
        for target_max_dim in scales_to_try:
            scale = min(1.0, target_max_dim / float(max(orig_h, orig_w)))
            if scale < 1.0:
                work_w = max(32, int(round(orig_w * scale)))
                work_h = max(32, int(round(orig_h * scale)))
                work_img = cv2.resize(bgr_img, (work_w, work_h), interpolation=cv2.INTER_AREA)
            else:
                work_img = bgr_img
                work_h, work_w = orig_h, orig_w

            with self._detector_lock:
                self.yunet.setInputSize((int(work_w), int(work_h)))
                _, raw_faces = self.yunet.detect(work_img)

            if raw_faces is not None and len(raw_faces) > 0:
                results = []
                inv_scale = 1.0 / scale
                for row in raw_faces:
                    x = max(0, int(round(float(row[0]) * inv_scale)))
                    y = max(0, int(round(float(row[1]) * inv_scale)))
                    w = min(orig_w - x, max(1, int(round(float(row[2]) * inv_scale))))
                    h = min(orig_h - y, max(1, int(round(float(row[3]) * inv_scale))))
                    if w < 20 or h < 20:
                        continue
                    landmarks = (row[4:14].reshape((5, 2)).astype(np.float32) * inv_scale)
                    det_conf = float(row[14])
                    results.append({
                        'box': [x, y, w, h],
                        'landmarks': landmarks,
                        'det_confidence': round(det_conf, 4),
                        'detector': 'yunet',
                    })
                if results:
                    results.sort(key=lambda item: item['box'][2] * item['box'][3], reverse=True)
                    return results
        return []

    def _detect_faces_detailed(self, image_np):
        """
        Detects faces across normal, low-light, and +/-15 deg tilted webcam frames.
        Returns list of dicts {'box', 'landmarks', 'det_confidence', 'detector'}.
        """
        if image_np is None or image_np.size == 0:
            return []

        # Pass 1: Standard multi-scale YuNet CNN detection
        detections = self._run_yunet_on_image(image_np)
        if detections:
            return detections

        # Pass 2: Gamma enhancement if dark or low-contrast lighting
        gray = cv2.cvtColor(image_np, cv2.COLOR_BGR2GRAY)
        if float(np.mean(gray)) < 95.0:
            gamma_img = self._apply_gamma_bgr(image_np, gamma=1.6)
            detections = self._run_yunet_on_image(gamma_img)
            if detections:
                return detections

        # Pass 3: Mild +/-15 degree tilt sweep mapped back to original coords
        orig_h, orig_w = image_np.shape[:2]
        scale = min(1.0, 640.0 / float(max(orig_h, orig_w)))
        work_img = (
            cv2.resize(image_np, (max(32, int(orig_w * scale)), max(32, int(orig_h * scale))), interpolation=cv2.INTER_AREA)
            if scale < 1.0 else image_np
        )
        wh, ww = work_img.shape[:2]
        inv_scale = 1.0 / scale
        for angle in (-15.0, 15.0):
            rot_mat = cv2.getRotationMatrix2D((ww / 2.0, wh / 2.0), angle, 1.0)
            rotated = cv2.warpAffine(work_img, rot_mat, (ww, wh), borderMode=cv2.BORDER_REPLICATE)
            rot_dets = self._run_yunet_on_image(rotated)
            if rot_dets:
                inv_mat = cv2.getRotationMatrix2D((ww / 2.0, wh / 2.0), -angle, 1.0)
                mapped = []
                for det in rot_dets:
                    bx, by, bw, bh = det['box']
                    cx, cy = bx + bw / 2.0, by + bh / 2.0
                    nx = inv_mat[0, 0] * cx + inv_mat[0, 1] * cy + inv_mat[0, 2]
                    ny = inv_mat[1, 0] * cx + inv_mat[1, 1] * cy + inv_mat[1, 2]
                    ox = max(0, int(round((nx - bw / 2.0) * inv_scale)))
                    oy = max(0, int(round((ny - bh / 2.0) * inv_scale)))
                    ow_b = min(orig_w - ox, max(20, int(round(bw * inv_scale))))
                    oh_b = min(orig_h - oy, max(20, int(round(bh * inv_scale))))

                    lm_orig = None
                    if det['landmarks'] is not None:
                        pts = det['landmarks']
                        ones = np.ones((pts.shape[0], 1), dtype=np.float32)
                        pts_h = np.hstack([pts, ones])
                        lm_orig = (pts_h @ inv_mat.T).astype(np.float32) * inv_scale

                    mapped.append({
                        'box': [ox, oy, ow_b, oh_b],
                        'landmarks': lm_orig,
                        'det_confidence': det['det_confidence'],
                        'detector': 'yunet_rotated',
                    })
                if mapped:
                    mapped.sort(key=lambda item: item['box'][2] * item['box'][3], reverse=True)
                    return mapped

        # Only fall back to Haar if YuNet failed to load completely (never inject Haar false positives when YuNet runs)
        if self.yunet is None and self.face_cascades:
            clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
            clahe_gray = clahe.apply(gray)
            for clf in self.face_cascades:
                try:
                    faces = clf.detectMultiScale(clahe_gray, scaleFactor=1.08, minNeighbors=4, minSize=(32, 32))
                    if len(faces) > 0:
                        res = [
                            {'box': [int(x), int(y), int(w), int(h)], 'landmarks': None, 'det_confidence': 0.5, 'detector': 'haar_fallback'}
                            for (x, y, w, h) in faces
                        ]
                        res.sort(key=lambda item: item['box'][2] * item['box'][3], reverse=True)
                        return res
                except Exception:
                    continue

        return []

    def _detect_faces_robust(self, image_np):
        """Backward-compatible wrapper returning [[x, y, w, h], ...] sorted largest-first."""
        return [d['box'] for d in self._detect_faces_detailed(image_np)]

    def _align_face_to_112(self, image_np, face_box, landmarks=None):
        """
        Aligns the detected face onto ArcFace's canonical 112x112 reference template.
        Prefers 5-point similarity transform; falls back to eye deskew crop when landmarks unavailable.
        Returns (aligned_112_bgr, is_aligned, alignment_method).
        """
        if image_np is None or image_np.size == 0:
            return None, False, 'invalid_image'

        if landmarks is not None and landmarks.shape == (5, 2) and np.all(np.isfinite(landmarks)):
            try:
                eye_dist = float(np.linalg.norm(landmarks[1] - landmarks[0]))
                if eye_dist >= 6.0:
                    M, _ = cv2.estimateAffinePartial2D(landmarks, _ARCFACE_REF_POINTS, method=cv2.LMEDS)
                    if M is not None and M.shape == (2, 3) and np.all(np.isfinite(M)):
                        scale_est = math.hypot(float(M[0, 0]), float(M[0, 1]))
                        if 0.05 <= scale_est <= 15.0:
                            aligned = cv2.warpAffine(
                                image_np, M, (112, 112),
                                flags=cv2.INTER_LINEAR,
                                borderMode=cv2.BORDER_CONSTANT,
                                borderValue=(0, 0, 0),
                            )
                            if aligned is not None and aligned.shape == (112, 112, 3):
                                return aligned, True, 'yunet_5pt_similarity'
            except Exception as exc:
                logger.warning("5-point similarity alignment failed, trying crop fallback: %s", exc)

        # Fallback alignment (eye cascade deskew + 112x112 resize)
        x, y, w, h = face_box
        ih, iw = image_np.shape[:2]
        crop = image_np[max(0, y):min(ih, y + h), max(0, x):min(iw, x + w)]
        if crop is None or crop.size == 0 or crop.shape[0] < 16 or crop.shape[1] < 16:
            return None, False, 'empty_crop'

        is_eye_aligned = False
        if self.eye_cascade is not None and crop.shape[0] >= 48 and crop.shape[1] >= 48:
            try:
                upper = cv2.cvtColor(crop[: int(crop.shape[0] * 0.6), :], cv2.COLOR_BGR2GRAY)
                eyes = self.eye_cascade.detectMultiScale(
                    upper, scaleFactor=1.1, minNeighbors=3,
                    minSize=(max(10, crop.shape[1] // 10), max(10, crop.shape[0] // 10)),
                )
                if len(eyes) >= 2:
                    eyes = sorted(eyes, key=lambda e: e[2] * e[3], reverse=True)[:4]
                    p1 = (eyes[0][0] + eyes[0][2] / 2.0, eyes[0][1] + eyes[0][3] / 2.0)
                    p2 = (eyes[1][0] + eyes[1][2] / 2.0, eyes[1][1] + eyes[1][3] / 2.0)
                    if p1[0] > p2[0]:
                        p1, p2 = p2, p1
                    if abs(p2[0] - p1[0]) > crop.shape[1] * 0.22:
                        angle = math.degrees(math.atan2(p2[1] - p1[1], p2[0] - p1[0]))
                        if abs(angle) <= 25.0:
                            rot_mat = cv2.getRotationMatrix2D((crop.shape[1] / 2.0, crop.shape[0] / 2.0), angle, 1.0)
                            crop = cv2.warpAffine(crop, rot_mat, (crop.shape[1], crop.shape[0]), borderMode=cv2.BORDER_REPLICATE)
                            is_eye_aligned = True
            except Exception:
                pass

        resized = cv2.resize(crop, (112, 112), interpolation=cv2.INTER_LINEAR)
        return resized, is_eye_aligned, ('eye_deskew_112' if is_eye_aligned else 'bbox_resize_112')

    def _encode_aligned_face(self, aligned_112):
        """Runs InsightFace ArcFace (`w600k_mbf.onnx`) forward pass on a 112x112 BGR aligned crop."""
        if self.arcface_net is None:
            raise RuntimeError("ArcFace ONNX encoder is not initialized.")
        if aligned_112 is None or aligned_112.shape != (112, 112, 3):
            raise ValueError("Aligned face input must have shape (112, 112, 3).")

        blob = cv2.dnn.blobFromImage(
            aligned_112,
            scalefactor=1.0 / 127.5,
            size=(112, 112),
            mean=(127.5, 127.5, 127.5),
            swapRB=True,
            crop=False,
        )
        with self._encoder_lock:
            self.arcface_net.setInput(blob)
            raw = self.arcface_net.forward()

        vec = raw.flatten().astype(np.float32)
        if vec.shape[0] != self.EMBEDDING_DIM or not np.all(np.isfinite(vec)):
            raise ValueError(f"Invalid ArcFace embedding vector output (shape={vec.shape}).")

        norm = float(np.linalg.norm(vec))
        if norm < 1e-6:
            raise ValueError("Degenerate zero-norm ArcFace embedding generated.")

        vec = vec / norm
        return vec.tolist()

    def _assess_quality_and_liveness(self, bgr_crop, is_detected):
        """Evaluates face sharpness, lighting, contrast, and anti-spoof texture for webcams."""
        gray_crop = cv2.cvtColor(bgr_crop, cv2.COLOR_BGR2GRAY)
        blur_score = float(cv2.Laplacian(gray_crop, cv2.CV_64F).var())
        brightness = float(np.mean(gray_crop))
        contrast_std = float(np.std(gray_crop))

        ycrcb = cv2.cvtColor(bgr_crop, cv2.COLOR_BGR2YCrCb)
        chroma_richness = float(np.std(ycrcb[:, :, 1])) + float(np.std(ycrcb[:, :, 2]))

        lighting_status = (
            'Optimal' if 45 <= brightness <= 220
            else ('Low Light' if brightness < 45 else 'Overexposed')
        )

        reasons = []
        fh, fw = bgr_crop.shape[:2]
        too_small = min(fh, fw) < 24
        if too_small:
            reasons.append(f'Face too small ({fw}x{fh}px; move closer)')
        if not is_detected:
            reasons.append('No clear face detected')
        if blur_score < 3.5:
            reasons.append('Severe motion blur or flat frame')
        if contrast_std < 8.0:
            reasons.append('Flat/low-contrast frame (possible spoof screen or occlusion)')
        if brightness < 15.0 or brightness > 248.0:
            reasons.append(f'Extreme illumination ({lighting_status})')
        if chroma_richness < 2.5 and contrast_std < 14.0:
            reasons.append('Insufficient facial texture/chrominance variation')

        sharp_norm = min(1.0, blur_score / 80.0)
        contrast_norm = min(1.0, contrast_std / 45.0)
        light_norm = 1.0 if 45 <= brightness <= 220 else max(0.2, 1.0 - abs(brightness - 135.0) / 135.0)
        quality_score = round((0.40 * sharp_norm + 0.35 * contrast_norm + 0.25 * light_norm) * 100.0, 1)

        return {
            'is_detected': is_detected,
            'too_small': too_small,
            'face_size': [int(fw), int(fh)],
            'blur_score': round(blur_score, 1),
            'is_sharp': blur_score >= 12.0,
            'brightness': round(brightness, 1),
            'contrast_std': round(contrast_std, 1),
            'lighting_status': lighting_status,
            'quality_score': quality_score,
            'liveness_passed': len(reasons) == 0,
            'liveness_reasons': reasons,
        }

    def analyze_face_for_recognition(self, image_np, allow_fallback=False):
        """
        Runs full diagnostic face recognition pipeline:
        Detection -> Alignment (112x112) -> Quality/Liveness -> ArcFace 512-d Embedding.
        Always returns structured result dict with explicit `ok` and `error_code` on failure.
        """
        if image_np is None or not isinstance(image_np, np.ndarray) or image_np.size == 0:
            logger.warning("Face pipeline failed [FRAME_NOT_AVAILABLE]: empty image buffer")
            return {
                'ok': False,
                'error_code': 'FRAME_NOT_AVAILABLE',
                'error_detail': 'Captured video frame is empty or invalid.',
            }

        if self.yunet is None and not self.face_cascades:
            logger.error("Face pipeline failed [RECOGNITION_FAILED]: no face detector loaded")
            return {
                'ok': False,
                'error_code': 'RECOGNITION_FAILED',
                'error_detail': 'Face detection model failed to initialize on server.',
            }

        if self.arcface_net is None:
            logger.error("Face pipeline failed [EMBEDDING_GENERATION_FAILED]: ArcFace ONNX encoder missing")
            return {
                'ok': False,
                'error_code': 'EMBEDDING_GENERATION_FAILED',
                'error_detail': 'ArcFace embedding model failed to initialize on server.',
            }

        detections = self._detect_faces_detailed(image_np)
        is_detected = len(detections) > 0

        if not is_detected:
            if not allow_fallback:
                logger.info("Face pipeline [FACE_NOT_DETECTED]: 0 faces detected in frame shape=%s", image_np.shape)
                return {
                    'ok': False,
                    'error_code': 'FACE_NOT_DETECTED',
                    'error_detail': 'No human face detected in frame. Ensure face is clearly visible and centered.',
                    'face_count': 0,
                }
            h, w = image_np.shape[:2]
            primary = {
                'box': [int(w * 0.25), int(h * 0.15), max(32, int(w * 0.5)), max(32, int(h * 0.55))],
                'landmarks': None,
                'det_confidence': 0.0,
                'detector': 'synthetic_fallback',
            }
        else:
            primary = detections[0]

        face_box = primary['box']
        x, y, bw, bh = face_box
        ih, iw = image_np.shape[:2]
        cropped = image_np[max(0, y):min(ih, y + bh), max(0, x):min(iw, x + bw)]
        if cropped.size == 0:
            logger.warning("Face pipeline failed [FACE_ALIGNMENT_FAILED]: empty bounding crop %s", face_box)
            return {
                'ok': False,
                'error_code': 'FACE_ALIGNMENT_FAILED',
                'error_detail': 'Detected face region could not be cropped cleanly.',
                'box': face_box,
                'face_count': len(detections),
            }

        quality = self._assess_quality_and_liveness(cropped, is_detected=is_detected)

        aligned_112, is_aligned, alignment_method = self._align_face_to_112(
            image_np, face_box, landmarks=primary['landmarks']
        )
        if aligned_112 is None:
            logger.warning("Face pipeline failed [FACE_ALIGNMENT_FAILED]: method=%s box=%s", alignment_method, face_box)
            return {
                'ok': False,
                'error_code': 'FACE_ALIGNMENT_FAILED',
                'error_detail': f'Face landmark alignment failed ({alignment_method}).',
                'box': face_box,
                'face_count': len(detections),
                'quality': quality,
            }

        try:
            embedding = self._encode_aligned_face(aligned_112)
        except Exception as exc:
            logger.error("Face pipeline failed [EMBEDDING_GENERATION_FAILED]: %s", exc)
            return {
                'ok': False,
                'error_code': 'EMBEDDING_GENERATION_FAILED',
                'error_detail': f'ArcFace embedding extraction failed: {exc}',
                'box': face_box,
                'face_count': len(detections),
                'quality': quality,
            }

        emb_hash = hashlib.sha256(','.join(f'{v:.5f}' for v in embedding).encode('utf-8')).hexdigest()
        logger.debug(
            "Face extracted: detector=%s conf=%s align=%s(%s) blur=%.1f light=%s dim=%d",
            primary['detector'], primary['det_confidence'], is_aligned, alignment_method,
            quality['blur_score'], quality['lighting_status'], len(embedding),
        )

        return {
            'ok': True,
            'error_code': None,
            'error_detail': None,
            'box': face_box,
            'face_count': len(detections),
            'det_confidence': primary['det_confidence'],
            'detector': primary['detector'],
            'embedding': embedding,
            'embedding_dim': len(embedding),
            'quality': quality,
            'is_aligned': is_aligned,
            'alignment_method': alignment_method,
            'embedding_hash': emb_hash,
            'model_name': self.MODEL_LABEL,
        }

    def extract_embedding_with_details(self, image_np, allow_fallback=False):
        """Detects primary face, evaluates quality/liveness, and returns 512-d ArcFace embedding details or None."""
        res = self.analyze_face_for_recognition(image_np, allow_fallback=allow_fallback)
        if not res or not res.get('ok'):
            return None
        return res

    def extract_embedding(self, image_np, allow_fallback=False):
        """Backward-compatible API returning (face_box, embedding_vector) or (None, None)."""
        details = self.extract_embedding_with_details(image_np, allow_fallback=allow_fallback)
        if not details:
            return None, None
        return details['box'], details['embedding']

    def extract_all_faces(self, image_np):
        """Extracts aligned 512-d ArcFace embeddings for every visible face in a frame."""
        detections = self._detect_faces_detailed(image_np)
        results = []
        ih, iw = image_np.shape[:2] if image_np is not None else (0, 0)
        for det in detections:
            x, y, w, h = det['box']
            cropped = image_np[max(0, y):min(ih, y + h), max(0, x):min(iw, x + w)]
            if cropped.size == 0:
                continue
            quality = self._assess_quality_and_liveness(cropped, is_detected=True)
            aligned_112, is_aligned, align_method = self._align_face_to_112(
                image_np, det['box'], landmarks=det['landmarks']
            )
            if aligned_112 is None:
                continue
            try:
                emb = self._encode_aligned_face(aligned_112)
            except Exception as exc:
                logger.warning("Skipping face %s during multi-face extraction: %s", det['box'], exc)
                continue
            results.append({
                'box': [int(x), int(y), int(w), int(h)],
                'embedding': emb,
                'quality': quality,
                'is_aligned': is_aligned,
                'alignment_method': align_method,
                'det_confidence': det['det_confidence'],
            })
        return results

    @staticmethod
    def compute_centroid_embedding(embeddings):
        valid = [np.array(e, dtype=np.float32) for e in embeddings if e and len(e) > 0]
        if not valid:
            return None
        target_dim = len(valid[-1])
        same_dim = [v for v in valid if len(v) == target_dim]
        aligned = [v / max(1e-8, np.linalg.norm(v)) for v in same_dim]
        centroid = np.mean(aligned, axis=0)
        norm = np.linalg.norm(centroid)
        if norm > 0:
            centroid = centroid / norm
        return centroid.tolist()

    def calculate_similarity(self, embedding1, embedding2):
        if not embedding1 or not embedding2:
            return 0.0

        vec1 = np.array(embedding1, dtype=np.float32)
        vec2 = np.array(embedding2, dtype=np.float32)
        if len(vec1) != len(vec2):
            return 0.0

        norm1 = float(np.linalg.norm(vec1))
        norm2 = float(np.linalg.norm(vec2))
        if norm1 == 0.0 or norm2 == 0.0 or not np.all(np.isfinite(vec1)) or not np.all(np.isfinite(vec2)):
            return 0.0

        cosine_sim = float(np.dot(vec1, vec2) / (norm1 * norm2))
        return max(0.0, min(100.0, cosine_sim * 100.0))

    def _worker_best_similarity(self, target_embedding, worker):
        scores = []
        incompatible = False
        target_dim = len(target_embedding) if target_embedding else 0

        if getattr(worker, 'face_encoding', None):
            if len(worker.face_encoding) != target_dim:
                incompatible = True
            else:
                scores.append(self.calculate_similarity(target_embedding, worker.face_encoding))

        prefetched = getattr(worker, '_prefetched_objects_cache', {})
        if 'registered_faces' in prefetched:
            faces_iter = prefetched['registered_faces']
        elif getattr(worker, 'pk', None) is not None and hasattr(worker, 'registered_faces'):
            faces_iter = worker.registered_faces.all()
        else:
            faces_iter = []

        for wf in faces_iter:
            vec = getattr(wf, 'embedding_vector', None)
            if vec:
                if len(vec) != target_dim:
                    incompatible = True
                else:
                    scores.append(self.calculate_similarity(target_embedding, vec))

        return (max(scores) if scores else 0.0), incompatible

    def match_worker_with_diagnostics(self, target_embedding, worker_records, threshold=None, min_margin=None):
        thresh = float(self.DEFAULT_THRESHOLD if threshold is None else threshold)
        margin_req = float(self.MIN_MARGIN if min_margin is None else min_margin)

        if not target_embedding or not worker_records:
            return None, 0.0, {
                'reason': 'No registered biometric templates available',
                'ambiguous': False,
                'incompatible_templates': 0,
            }

        scored = []
        incompatible_count = 0
        for worker in worker_records:
            if not getattr(worker, 'is_active', True):
                continue
            sim, incompatible = self._worker_best_similarity(target_embedding, worker)
            if incompatible and sim == 0.0:
                incompatible_count += 1
            if sim > 0:
                scored.append((sim, worker))

        if incompatible_count > 0:
            logger.warning(
                "Skipped %d active worker template(s) due to embedding dimension mismatch (expected %d-d).",
                incompatible_count, len(target_embedding),
            )

        if not scored:
            reason = (
                f'{incompatible_count} worker template(s) use legacy dimensions and require re-enrollment'
                if incompatible_count > 0 else 'No enrolled face templates found'
            )
            return None, 0.0, {
                'reason': reason,
                'ambiguous': False,
                'incompatible_templates': incompatible_count,
            }

        scored.sort(key=lambda item: item[0], reverse=True)
        best_score, best_worker = scored[0]
        second_score = scored[1][0] if len(scored) > 1 else 0.0
        margin = best_score - second_score

        if best_score < thresh:
            logger.info(
                "Face match rejected [below_threshold]: best=%s (%.1f%% < %.1f%%), second=%.1f%%",
                best_worker.worker_id, best_score, thresh, second_score,
            )
            return None, round(best_score, 1), {
                'reason': f'Best score {round(best_score, 1)}% below threshold {thresh}%',
                'best_score': round(best_score, 1),
                'second_best_score': round(second_score, 1),
                'margin': round(margin, 1),
                'ambiguous': False,
                'incompatible_templates': incompatible_count,
            }

        if len(scored) > 1 and best_score < 90.0 and margin < margin_req:
            logger.info(
                "Face match rejected [ambiguous]: best=%s (%.1f%%), second=%s (%.1f%%), margin=%.1f%% < %.1f%%",
                best_worker.worker_id, best_score, scored[1][1].worker_id, second_score, margin, margin_req,
            )
            return None, round(best_score, 1), {
                'reason': f'Ambiguous match between multiple workers (margin {round(margin, 1)}% < {margin_req}%)',
                'best_score': round(best_score, 1),
                'second_best_score': round(second_score, 1),
                'margin': round(margin, 1),
                'ambiguous': True,
                'incompatible_templates': incompatible_count,
            }

        logger.info(
            "Face verified: worker=%s (%s) sim=%.1f%% margin=%.1f%% threshold=%.1f%%",
            best_worker.worker_id, best_worker.full_name, best_score, margin, thresh,
        )
        return best_worker, round(best_score, 1), {
            'reason': 'Verified identity match',
            'best_score': round(best_score, 1),
            'second_best_score': round(second_score, 1),
            'margin': round(margin, 1),
            'ambiguous': False,
            'incompatible_templates': incompatible_count,
        }

    def match_worker(self, target_embedding, worker_records, threshold=None):
        worker, score, _ = self.match_worker_with_diagnostics(target_embedding, worker_records, threshold=threshold)
        return worker, score
