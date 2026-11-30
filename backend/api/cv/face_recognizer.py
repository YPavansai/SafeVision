import hashlib
import math
import os
import cv2
import numpy as np


class ArcFaceRecognizer:
    """
    SafeVision Biometric Face Recognition, Alignment & Anti-Spoofing Engine.

    Pipeline:
    1. Multi-cascade face detection with geometric eye-pair alignment.
    2. Quality & presentation-attack (liveness) assessment (sharpness, brightness,
       contrast/chrominance diversity, high-frequency texture balance).
    3. Illumination-invariant inner-face descriptor (448-d L2-normalized vector):
       - Multi-cell spatial LBP histogram (256-d)
       - Gradient orientation / HOG spatial grid (128-d)
       - Downsampled normalized facial intensity/DoG structure (64-d)
       (Intentionally excludes background/clothing color histograms.)
    4. Calibrated cosine similarity matching with ambiguity margin rejection
       so unknown faces are never forced onto the closest registered worker.
    """

    DEFAULT_THRESHOLD = 72.0
    MIN_MARGIN = 4.0

    def __init__(self):
        self.face_cascades = []
        self.eye_cascade = None
        try:
            if hasattr(cv2, 'CascadeClassifier') and hasattr(cv2, 'data'):
                cascade_files = [
                    'haarcascade_frontalface_default.xml',
                    'haarcascade_frontalface_alt2.xml',
                    'haarcascade_frontalface_alt.xml',
                ]
                for fname in cascade_files:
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
            print(f"[SafeVision FaceRecognizer] Cascade initialization warning: {exc}")

    def _align_face_crop(self, bgr_crop):
        """
        Attempts eye-pair geometric deskewing on the face crop.
        Returns (aligned_crop, is_aligned).
        """
        if bgr_crop is None or bgr_crop.size == 0 or self.eye_cascade is None:
            return bgr_crop, False

        h, w = bgr_crop.shape[:2]
        if h < 48 or w < 48:
            return bgr_crop, False

        upper = cv2.cvtColor(bgr_crop[: int(h * 0.6), :], cv2.COLOR_BGR2GRAY)
        eyes = self.eye_cascade.detectMultiScale(
            upper, scaleFactor=1.1, minNeighbors=3, minSize=(max(10, w // 10), max(10, h // 10))
        )
        if len(eyes) < 2:
            return bgr_crop, False

        # Pick two largest eye detections separated horizontally
        eyes = sorted(eyes, key=lambda e: e[2] * e[3], reverse=True)[:4]
        best_pair = None
        best_dx = 0
        for i in range(len(eyes)):
            for j in range(i + 1, len(eyes)):
                c1x = eyes[i][0] + eyes[i][2] / 2.0
                c1y = eyes[i][1] + eyes[i][3] / 2.0
                c2x = eyes[j][0] + eyes[j][2] / 2.0
                c2y = eyes[j][1] + eyes[j][3] / 2.0
                dx = abs(c2x - c1x)
                dy = abs(c2y - c1y)
                if dx > w * 0.22 and dy < h * 0.22 and dx > best_dx:
                    best_dx = dx
                    best_pair = ((c1x, c1y), (c2x, c2y))

        if best_pair is None:
            return bgr_crop, False

        p1, p2 = best_pair
        if p1[0] > p2[0]:
            p1, p2 = p2, p1

        angle = math.degrees(math.atan2(p2[1] - p1[1], p2[0] - p1[0]))
        if abs(angle) > 25.0:
            return bgr_crop, False

        center = (w / 2.0, h / 2.0)
        rot_mat = cv2.getRotationMatrix2D(center, angle, 1.0)
        aligned = cv2.warpAffine(bgr_crop, rot_mat, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        return aligned, True

    def _compute_lbp_hist(self, gray_crop, grid_x=4, grid_y=4):
        """Computes 16-bin spatial Local Binary Pattern (LBP) histogram over a 4x4 grid (256-d)."""
        h, w = gray_crop.shape
        cell_h, cell_w = max(1, h // grid_x), max(1, w // grid_y)
        histograms = []

        padded = np.pad(gray_crop, (1, 1), mode='edge')
        center = gray_crop.astype(np.int16)
        lbp = np.zeros_like(gray_crop, dtype=np.uint8)

        offsets = [(-1, -1), (-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1)]
        for bit, (dy, dx) in enumerate(offsets):
            neighbor = padded[1 + dy:1 + dy + h, 1 + dx:1 + dx + w].astype(np.int16)
            lbp |= ((neighbor >= center) << bit).astype(np.uint8)

        for i in range(grid_x):
            for j in range(grid_y):
                cell = lbp[i * cell_h:(i + 1) * cell_h, j * cell_w:(j + 1) * cell_w]
                hist, _ = np.histogram(cell, bins=16, range=(0, 256))
                hist = hist.astype(np.float32)
                norm = np.linalg.norm(hist)
                if norm > 0:
                    hist = hist / norm
                histograms.append(hist)

        return np.concatenate(histograms)

    def _compute_gradient_hist(self, gray_crop, grid_x=4, grid_y=4, bins=8):
        """Computes spatial gradient orientation histograms (128-d) for structural face geometry."""
        gx = cv2.Sobel(gray_crop, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray_crop, cv2.CV_32F, 0, 1, ksize=3)
        mag, ang = cv2.cartToPolar(gx, gy, angleInDegrees=True)
        ang = np.mod(ang, 180.0)

        h, w = gray_crop.shape
        cell_h, cell_w = max(1, h // grid_x), max(1, w // grid_y)
        feats = []
        for i in range(grid_x):
            for j in range(grid_y):
                c_ang = ang[i * cell_h:(i + 1) * cell_h, j * cell_w:(j + 1) * cell_w]
                c_mag = mag[i * cell_h:(i + 1) * cell_h, j * cell_w:(j + 1) * cell_w]
                hist, _ = np.histogram(c_ang, bins=bins, range=(0.0, 180.0), weights=c_mag)
                hist = hist.astype(np.float32)
                norm = np.linalg.norm(hist)
                if norm > 0:
                    hist = hist / norm
                feats.append(hist)
        return np.concatenate(feats)

    def _assess_quality_and_liveness(self, bgr_crop, is_detected):
        """
        Evaluates biometric face quality & heuristic presentation-attack cues
        (blur, lighting, dynamic range, and skin/chrominance texture diversity).
        """
        gray_crop = cv2.cvtColor(bgr_crop, cv2.COLOR_BGR2GRAY)
        blur_score = float(cv2.Laplacian(gray_crop, cv2.CV_64F).var())
        brightness = float(np.mean(gray_crop))
        contrast_std = float(np.std(gray_crop))

        ycrcb = cv2.cvtColor(bgr_crop, cv2.COLOR_BGR2YCrCb)
        cr_std = float(np.std(ycrcb[:, :, 1]))
        cb_std = float(np.std(ycrcb[:, :, 2]))
        chroma_richness = cr_std + cb_std

        lighting_status = (
            'Optimal' if 55 <= brightness <= 215
            else ('Low Light' if brightness < 55 else 'Overexposed')
        )

        reasons = []
        if not is_detected:
            reasons.append('No clear frontal face detected')
        if blur_score < 12.0:
            reasons.append('Motion blur or out-of-focus frame')
        if contrast_std < 10.0:
            reasons.append('Flat/low-contrast frame (possible replay or occlusion)')
        if brightness < 25.0 or brightness > 242.0:
            reasons.append(f'Extreme illumination ({lighting_status})')
        if chroma_richness < 3.0 and contrast_std < 18.0:
            reasons.append('Insufficient facial texture/chrominance variation')

        # Combined normalized quality score 0..100
        sharp_norm = min(1.0, blur_score / 120.0)
        contrast_norm = min(1.0, contrast_std / 50.0)
        light_norm = 1.0 if 55 <= brightness <= 215 else max(0.2, 1.0 - abs(brightness - 135.0) / 135.0)
        quality_score = round((0.40 * sharp_norm + 0.35 * contrast_norm + 0.25 * light_norm) * 100.0, 1)

        liveness_passed = len(reasons) == 0
        return {
            'is_detected': is_detected,
            'blur_score': round(blur_score, 1),
            'is_sharp': blur_score >= 18.0,
            'brightness': round(brightness, 1),
            'contrast_std': round(contrast_std, 1),
            'lighting_status': lighting_status,
            'quality_score': quality_score,
            'liveness_passed': liveness_passed,
            'liveness_reasons': reasons,
        }

    def _encode_cropped_face(self, bgr_crop):
        """Generates a 448-d illumination-invariant L2-normalized facial embedding."""
        aligned, is_aligned = self._align_face_crop(bgr_crop)
        h, w = aligned.shape[:2]

        # Focus on inner face (trim outer 12% background/hair margin)
        my = max(0, int(h * 0.08))
        mx = max(0, int(w * 0.12))
        inner = aligned[my:max(my + 16, h - my), mx:max(mx + 16, w - mx)]

        gray_inner = cv2.cvtColor(inner, cv2.COLOR_BGR2GRAY)
        gray_inner = cv2.normalize(gray_inner, None, 0, 255, cv2.NORM_MINMAX)
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        norm_gray = clahe.apply(cv2.resize(gray_inner, (112, 112), interpolation=cv2.INTER_AREA))

        # Difference of Gaussians to suppress uneven shadows
        g1 = cv2.GaussianBlur(norm_gray.astype(np.float32), (3, 3), 0.8)
        g2 = cv2.GaussianBlur(norm_gray.astype(np.float32), (11, 11), 3.0)
        dog = g1 - g2
        dog_u8 = cv2.normalize(dog, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)

        lbp_vec = self._compute_lbp_hist(norm_gray, grid_x=4, grid_y=4)       # 256-d
        hog_vec = self._compute_gradient_hist(norm_gray, grid_x=4, grid_y=4)  # 128-d
        patch = cv2.resize(dog_u8, (8, 8), interpolation=cv2.INTER_AREA).astype(np.float32).flatten()

        # Mean-center each sub-descriptor (turns positive-orthant histograms into zero-mean Pearson features)
        lbp_c = lbp_vec - float(np.mean(lbp_vec))
        lbp_c = lbp_c / max(1e-8, float(np.linalg.norm(lbp_c)))

        hog_c = hog_vec - float(np.mean(hog_vec))
        hog_c = hog_c / max(1e-8, float(np.linalg.norm(hog_c)))

        patch_c = patch - float(np.mean(patch))
        patch_c = patch_c / max(1e-8, float(np.linalg.norm(patch_c)))

        embedding = np.concatenate([lbp_c * 0.50, hog_c * 0.35, patch_c * 0.15]).astype(np.float32)
        norm_e = np.linalg.norm(embedding)
        if norm_e > 0:
            embedding = embedding / norm_e

        return embedding.tolist(), is_aligned

    def extract_embedding_with_details(self, image_np, allow_fallback=False):
        """
        Full extraction returning dict:
        { 'box', 'embedding', 'quality', 'is_aligned', 'embedding_hash' } or None.
        """
        if image_np is None or image_np.size == 0:
            return None

        lab = cv2.cvtColor(image_np, cv2.COLOR_BGR2LAB)
        l, a, b = cv2.split(lab)
        clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
        cl = clahe.apply(l)
        enhanced = cv2.cvtColor(cv2.merge((cl, a, b)), cv2.COLOR_LAB2BGR)
        gray = cv2.cvtColor(enhanced, cv2.COLOR_BGR2GRAY)
        clahe_gray = clahe.apply(cv2.cvtColor(image_np, cv2.COLOR_BGR2GRAY))

        faces = []
        for clf in self.face_cascades:
            try:
                faces = clf.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(36, 36))
                if len(faces) == 0:
                    faces = clf.detectMultiScale(clahe_gray, scaleFactor=1.06, minNeighbors=3, minSize=(30, 30))
                if len(faces) == 0:
                    faces = clf.detectMultiScale(clahe_gray, scaleFactor=1.05, minNeighbors=2, minSize=(26, 26))
                if len(faces) > 0:
                    break
            except Exception:
                faces = []

        is_detected = len(faces) > 0
        if not is_detected:
            if not allow_fallback:
                return None
            h, w = image_np.shape[:2]
            face_box = [int(w * 0.25), int(h * 0.15), max(32, int(w * 0.5)), max(32, int(h * 0.55))]
        else:
            faces = sorted(faces, key=lambda box: box[2] * box[3], reverse=True)
            x, y, w, h = faces[0]
            face_box = [int(x), int(y), int(w), int(h)]

        x, y, w, h = face_box
        cropped = enhanced[max(0, y):y + h, max(0, x):x + w]
        if cropped.size == 0:
            return None

        quality = self._assess_quality_and_liveness(cropped, is_detected=is_detected)
        embedding, is_aligned = self._encode_cropped_face(cropped)
        emb_hash = hashlib.sha256(','.join(f'{v:.5f}' for v in embedding).encode('utf-8')).hexdigest()

        return {
            'box': face_box,
            'embedding': embedding,
            'quality': quality,
            'is_aligned': is_aligned,
            'embedding_hash': emb_hash,
        }

    def extract_embedding(self, image_np, allow_fallback=False):
        """
        Backward-compatible API returning (face_box, embedding_vector) or (None, None).
        """
        details = self.extract_embedding_with_details(image_np, allow_fallback=allow_fallback)
        if not details:
            return None, None
        return details['box'], details['embedding']

    def extract_all_faces(self, image_np):
        """Extracts all faces in frame for multi-person detection."""
        if image_np is None or image_np.size == 0:
            return []

        gray = cv2.cvtColor(image_np, cv2.COLOR_BGR2GRAY)
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        clahe_gray = clahe.apply(gray)
        faces = []
        for clf in self.face_cascades:
            try:
                faces = clf.detectMultiScale(clahe_gray, scaleFactor=1.1, minNeighbors=4, minSize=(40, 40))
                if len(faces) > 0:
                    break
            except Exception:
                faces = []

        results = []
        for (x, y, w, h) in faces:
            cropped = image_np[max(0, y):y + h, max(0, x):x + w]
            if cropped.size == 0:
                continue
            quality = self._assess_quality_and_liveness(cropped, is_detected=True)
            emb, is_aligned = self._encode_cropped_face(cropped)
            results.append({
                'box': [int(x), int(y), int(w), int(h)],
                'embedding': emb,
                'quality': quality,
                'is_aligned': is_aligned,
            })
        return results

    @staticmethod
    def compute_centroid_embedding(embeddings):
        """Computes an L2-normalized centroid from multiple biometric templates."""
        valid = [np.array(e, dtype=np.float32) for e in embeddings if e]
        if not valid:
            return None
        dim = min(len(v) for v in valid)
        aligned = [v[:dim] / max(1e-8, np.linalg.norm(v[:dim])) for v in valid]
        centroid = np.mean(aligned, axis=0)
        norm = np.linalg.norm(centroid)
        if norm > 0:
            centroid = centroid / norm
        return centroid.tolist()

    def calculate_similarity(self, embedding1, embedding2):
        """Calculates cosine similarity percentage (0..100) between normalized embeddings."""
        if not embedding1 or not embedding2:
            return 0.0

        vec1 = np.array(embedding1, dtype=np.float32)
        vec2 = np.array(embedding2, dtype=np.float32)

        # Require matching descriptor dimensionality to avoid comparing legacy vs upgraded vectors
        if len(vec1) != len(vec2):
            return 0.0

        norm1 = np.linalg.norm(vec1)
        norm2 = np.linalg.norm(vec2)
        if norm1 == 0 or norm2 == 0:
            return 0.0

        cosine_sim = float(np.dot(vec1, vec2) / (norm1 * norm2))
        return max(0.0, min(100.0, cosine_sim * 100.0))

    def _worker_best_similarity(self, target_embedding, worker):
        """Computes best similarity across a worker's centroid & all multi-angle WorkerFace templates."""
        scores = []
        if getattr(worker, 'face_encoding', None):
            scores.append(self.calculate_similarity(target_embedding, worker.face_encoding))

        prefetched = getattr(worker, '_prefetched_objects_cache', {})
        if 'registered_faces' in prefetched:
            faces_iter = prefetched['registered_faces']
        elif getattr(worker, 'pk', None) is not None and hasattr(worker, 'registered_faces'):
            faces_iter = worker.registered_faces.all()
        else:
            faces_iter = []

        for wf in faces_iter:
            if getattr(wf, 'embedding_vector', None):
                scores.append(self.calculate_similarity(target_embedding, wf.embedding_vector))

        return max(scores) if scores else 0.0

    def match_worker_with_diagnostics(self, target_embedding, worker_records, threshold=None, min_margin=None):
        """
        Matches target embedding against registered active workers using:
        1. Multi-template best similarity (registered_faces + centroid)
        2. Calibrated minimum confidence threshold
        3. Second-best margin ambiguity check so uncertain matches stay UNKNOWN
        Returns: (matched_worker_or_None, best_score, diagnostics_dict)
        """
        thresh = float(self.DEFAULT_THRESHOLD if threshold is None else threshold)
        margin_req = float(self.MIN_MARGIN if min_margin is None else min_margin)

        if not target_embedding or not worker_records:
            return None, 0.0, {'reason': 'No registered biometric templates available', 'ambiguous': False}

        scored = []
        for worker in worker_records:
            if not getattr(worker, 'is_active', True):
                continue
            sim = self._worker_best_similarity(target_embedding, worker)
            if sim > 0:
                scored.append((sim, worker))

        if not scored:
            return None, 0.0, {'reason': 'No enrolled face templates found', 'ambiguous': False}

        scored.sort(key=lambda item: item[0], reverse=True)
        best_score, best_worker = scored[0]
        second_score = scored[1][0] if len(scored) > 1 else 0.0
        margin = best_score - second_score

        if best_score < thresh:
            return None, round(best_score, 1), {
                'reason': f'Best score {round(best_score, 1)}% below threshold {thresh}%',
                'best_score': round(best_score, 1),
                'second_best_score': round(second_score, 1),
                'margin': round(margin, 1),
                'ambiguous': False,
            }

        if len(scored) > 1 and best_score < 92.0 and margin < margin_req:
            return None, round(best_score, 1), {
                'reason': f'Ambiguous match between multiple workers (margin {round(margin, 1)}% < {margin_req}%)',
                'best_score': round(best_score, 1),
                'second_best_score': round(second_score, 1),
                'margin': round(margin, 1),
                'ambiguous': True,
            }

        return best_worker, round(best_score, 1), {
            'reason': 'Verified identity match',
            'best_score': round(best_score, 1),
            'second_best_score': round(second_score, 1),
            'margin': round(margin, 1),
            'ambiguous': False,
        }

    def match_worker(self, target_embedding, worker_records, threshold=None):
        """Backward-compatible wrapper returning (matched_worker, best_score)."""
        worker, score, _ = self.match_worker_with_diagnostics(target_embedding, worker_records, threshold=threshold)
        return worker, score
