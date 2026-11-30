import cv2
import logging
import os
import threading
import time
import uuid
import numpy as np
from django.conf import settings
from .yolo_detector import SafetyYOLOv8Detector
from .face_recognizer import ArcFaceRecognizer
from .tracker import ByteTrackWorkerTracker

logger = logging.getLogger('safevision.ai')


class MediaProcessor:
    """
    SafeVision Pipeline Processor:
    Person Detection (YOLOv8) -> ByteTrack Tracking -> Face Recognition (ArcFace)
    -> Worker Identity Association -> Anatomical PPE Analysis.
    """

    def __init__(self):
        self.detector = SafetyYOLOv8Detector()
        self.face_recognizer = ArcFaceRecognizer()
        self.tracker = ByteTrackWorkerTracker()
        self._session_trackers = {}
        self._tracker_lock = threading.Lock()

    def _get_session_tracker(self, session_key=None):
        if not session_key:
            return self.tracker
        now = time.monotonic()
        with self._tracker_lock:
            stale = [k for k, v in self._session_trackers.items() if now - v['last_used'] > 300]
            for k in stale:
                del self._session_trackers[k]
            if len(self._session_trackers) >= 50 and session_key not in self._session_trackers:
                oldest = min(self._session_trackers.items(), key=lambda item: item[1]['last_used'])[0]
                del self._session_trackers[oldest]

            entry = self._session_trackers.get(session_key)
            if entry is None:
                entry = {'tracker': ByteTrackWorkerTracker(), 'last_used': now}
                self._session_trackers[session_key] = entry
            else:
                entry['last_used'] = now
            return entry['tracker']

    def get_system_status(self):
        yolo_online = self.detector.yolo is not None
        face_status = self.face_recognizer.get_model_status() if hasattr(self.face_recognizer, 'get_model_status') else {}
        arcface_online = bool(face_status.get('detector_loaded') and face_status.get('arcface_loaded'))
        bytetrack_online = self.tracker is not None
        opencv_online = hasattr(cv2, '__version__')

        return {
            'yolov8': 'ONLINE' if yolo_online else 'OFFLINE',
            'arcface': 'ONLINE' if arcface_online else 'OFFLINE',
            'bytetrack': 'ONLINE' if bytetrack_online else 'OFFLINE',
            'opencv': 'ONLINE' if opencv_online else 'OFFLINE',
            'database': 'ONLINE',
            'face_model': face_status,
            'model_info': {
                'model_name': self.detector.model_name,
                'device': self.detector.device,
                'total_classes': len(self.detector.model_classes),
                'supported_capabilities': self.detector.supported_capabilities,
                'init_error': self.detector.init_error,
            },
        }

    @staticmethod
    def _build_compliance_summary(workers_analysis, violations):
        total_workers = len(workers_analysis)
        compliant = sum(1 for w in workers_analysis if w['compliance_status'] == 'Compliant')
        non_compliant = sum(1 for w in workers_analysis if w['compliance_status'] == 'Non-Compliant')
        uncertain = total_workers - compliant - non_compliant
        cat_counts = {}
        for v in violations:
            v_type = v.get('type', 'Unknown')
            cat_counts[v_type] = cat_counts.get(v_type, 0) + 1
        return {
            'total_workers': total_workers,
            'compliant_workers': compliant,
            'non_compliant_workers': non_compliant,
            'uncertain_workers': uncertain,
            'total_violations': len(violations),
            'violation_categories': cat_counts,
        }

    def _associate_worker_faces(self, frame_np, workers_analysis, enrolled_workers, threshold=None):
        if not workers_analysis or not enrolled_workers or frame_np is None or frame_np.size == 0:
            return

        h, w = frame_np.shape[:2]
        claimed_worker_ids = {}

        for w_info in workers_analysis:
            wx1, wy1, wx2, wy2 = w_info['box']
            wh = max(1, wy2 - wy1)
            ww = max(1, wx2 - wx1)
            cx1 = max(0, int(wx1 - 0.05 * ww))
            cx2 = min(w, int(wx2 + 0.05 * ww))
            cy1 = max(0, int(wy1 - 0.05 * wh))
            cy2 = min(h, int(wy1 + 0.55 * wh))
            head_crop = frame_np[cy1:cy2, cx1:cx2]
            if head_crop.size == 0 or head_crop.shape[0] < 32 or head_crop.shape[1] < 32:
                continue

            details = self.face_recognizer.extract_embedding_with_details(head_crop, allow_fallback=False)
            if not details or not details['embedding']:
                continue
            if not details['quality'].get('liveness_passed', True):
                continue

            matched, score, _ = self.face_recognizer.match_worker_with_diagnostics(
                details['embedding'], enrolled_workers, threshold=threshold
            )
            if matched is not None:
                prev_claim = claimed_worker_ids.get(matched.worker_id)
                if prev_claim and prev_claim['score'] >= score:
                    continue
                if prev_claim:
                    prev_w = prev_claim['w_info']
                    prev_w['worker_pk'] = None
                    prev_w['worker_code'] = None
                    prev_w['worker_name'] = 'UNIDENTIFIED'
                    prev_w['recognition_status'] = 'UNKNOWN WORKER'
                    prev_w['employee_number'] = ''
                    prev_w['identity_confidence'] = 0.0

                claimed_worker_ids[matched.worker_id] = {'score': score, 'w_info': w_info}
                w_info['worker_pk'] = matched.id
                w_info['worker_code'] = matched.worker_id
                w_info['worker_name'] = matched.full_name
                w_info['recognition_status'] = 'Identified'
                w_info['employee_number'] = matched.employee_number or matched.worker_id
                w_info['identity_confidence'] = score

    def process_image(self, input_path, save_output=True, confidence_threshold=0.35, enrolled_workers=None, face_threshold=None):
        if not os.path.exists(input_path):
            raise FileNotFoundError(f"Image not found at {input_path}")

        img = cv2.imread(input_path)
        if img is None or img.size == 0:
            raise ValueError(f"Could not read image file {os.path.basename(input_path)}")

        annotated_img, detections, violations, workers_analysis = self.detector.detect_image(
            img, confidence_threshold=confidence_threshold
        )

        if enrolled_workers and workers_analysis:
            self._associate_worker_faces(img, workers_analysis, enrolled_workers, threshold=face_threshold)
            for w_info in workers_analysis:
                w_info.setdefault('worker_name', 'UNIDENTIFIED')
                w_info.setdefault('worker_code', None)
            if any(w.get('worker_code') for w in workers_analysis):
                annotated_img = img.copy()
                if max(img.shape[:2]) > self.detector.max_dim:
                    scale = self.detector.max_dim / float(max(img.shape[:2]))
                    annotated_img = cv2.resize(
                        annotated_img,
                        (int(img.shape[1] * scale), int(img.shape[0] * scale)),
                        interpolation=cv2.INTER_AREA,
                    )
                ppe_items = [d for d in detections if d['label'] in ('Helmet', 'Safety Vest', 'Gloves', 'Boots')]
                neg_items = [d for d in detections if d['label'].startswith('NO-')]
                machinery = [d for d in detections if 'Machinery' in d['label']]
                hazards_d = [d for d in detections if d['label'] in ('Fire', 'Smoke')]
                self.detector.render_annotations(annotated_img, workers_analysis, ppe_items, machinery, hazards_d, neg_items=neg_items)

        hazards = [d for d in detections if d['label'] in ('Fire', 'Smoke')]
        safety_score = self.calculate_safety_score(workers_analysis, hazards, violations)
        summary = self._build_compliance_summary(workers_analysis, violations)

        ext = os.path.splitext(input_path)[1].lower() or '.jpg'
        if ext not in ('.jpg', '.jpeg', '.png', '.webp', '.bmp'):
            ext = '.jpg'
        output_filename = f"processed_{uuid.uuid4().hex[:12]}{ext}"

        if settings.configured:
            output_dir = os.path.join(settings.MEDIA_ROOT, 'outputs')
            output_url = f"{settings.MEDIA_URL}outputs/{output_filename}"
        else:
            base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            output_dir = os.path.join(base_dir, 'media', 'outputs')
            output_url = f"/media/outputs/{output_filename}"

        os.makedirs(output_dir, exist_ok=True)
        output_filepath = os.path.join(output_dir, output_filename)

        if save_output:
            cv2.imwrite(output_filepath, annotated_img)

        del img
        del annotated_img

        return {
            'detections': detections,
            'violations': violations,
            'workers_analysis': workers_analysis,
            'summary': summary,
            'safety_score': safety_score,
            'output_url': output_url,
            'output_path': output_filepath,
            'total_objects': len(detections),
            'model_capabilities': self.detector.supported_capabilities,
            'model_info': {
                'model_name': self.detector.model_name,
                'total_classes': len(self.detector.model_classes),
                'device': self.detector.device,
            },
        }

    def process_video_frame(self, frame_np, frame_num=0, confidence_thresh=0.35, session_key=None, enrolled_workers=None, face_threshold=None):
        import time
        t0 = time.perf_counter()
        stage_diagnostics = {
            'yolo': 'pending',
            'tracking': 'pending',
            'face_recognition': 'skipped' if not enrolled_workers else 'pending',
            'ppe_evaluation': 'pending',
        }

        annotated_frame, detections, violations, workers_analysis = self.detector.detect_image(
            frame_np, confidence_threshold=confidence_thresh
        )
        stage_diagnostics['yolo'] = f"ok ({len(detections)} objects)"
        stage_diagnostics['ppe_evaluation'] = f"ok ({len(workers_analysis)} workers, {len(violations)} violations)"
        logger.info(
            "YOLO inference & PPE evaluation completed: frame=%s objects=%s workers=%s violations=%s",
            frame_num, len(detections), len(workers_analysis), len(violations),
        )

        tracker = self._get_session_tracker(session_key)
        face_failures = 0
        face_matched_count = 0
        with self._tracker_lock:
            tracked_workers, active_count = tracker.update(
                detections, frame_num, workers_analysis=workers_analysis
            )
            stage_diagnostics['tracking'] = f"ok ({active_count} tracks)"
            logger.info("ByteTrack tracking completed: frame=%s active_tracks=%s", frame_num, active_count)

            if enrolled_workers and tracked_workers:
                h, w = frame_np.shape[:2]
                for tw in tracked_workers:
                    num_tid = tw['numeric_track_id']
                    tinfo = tracker.active_tracks.get(num_tid, {})
                    id_age = abs(frame_num - tinfo.get('identity_verified_frame', -9999))
                    need_verify = (not tw.get('worker_id')) or (id_age >= 15)
                    if not need_verify:
                        if tw.get('worker_id'):
                            face_matched_count += 1
                        continue

                    wx1, wy1, wx2, wy2 = tw['box']
                    wh = max(1, wy2 - wy1)
                    ww = max(1, wx2 - wx1)
                    cx1 = max(0, int(wx1 - 0.05 * ww))
                    cx2 = min(w, int(wx2 + 0.05 * ww))
                    cy1 = max(0, int(wy1 - 0.05 * wh))
                    cy2 = min(h, int(wy1 + 0.55 * wh))
                    head_crop = frame_np[cy1:cy2, cx1:cx2]
                    if head_crop.size == 0 or head_crop.shape[0] < 32 or head_crop.shape[1] < 32:
                        continue

                    try:
                        details = self.face_recognizer.extract_embedding_with_details(head_crop, allow_fallback=False)
                        if not details or not details['embedding']:
                            continue
                        if not details['quality'].get('liveness_passed', True):
                            continue

                        matched, score, _ = self.face_recognizer.match_worker_with_diagnostics(
                            details['embedding'], enrolled_workers, threshold=face_threshold
                        )
                        if matched is not None:
                            face_matched_count += 1
                            tracker.assign_worker_identity(
                                num_tid,
                                {
                                    'worker_pk': matched.id,
                                    'worker_id': matched.worker_id,
                                    'worker_name': matched.full_name,
                                    'employee_number': matched.employee_number or matched.worker_id,
                                    'confidence': score,
                                },
                                frame_num,
                            )
                            tw['worker_pk'] = matched.id
                            tw['worker_id'] = matched.worker_id
                            tw['worker_name'] = matched.full_name
                            tw['employee_number'] = matched.employee_number or matched.worker_id
                            tw['identity_confidence'] = score
                    except Exception as face_exc:
                        face_failures += 1
                        logger.warning("Face recognition failed on track %s (PPE continues): %s", tw.get('track_id'), face_exc)

                if face_failures and not face_matched_count:
                    stage_diagnostics['face_recognition'] = f"failed ({face_failures} crop error(s); PPE active)"
                else:
                    stage_diagnostics['face_recognition'] = f"ok (matched={face_matched_count})"
                logger.info("Face recognition completed: %s", stage_diagnostics['face_recognition'])

        box_to_track = {tuple(tw['box']): tw for tw in tracked_workers}
        idx_to_track = {}
        for w_info in workers_analysis:
            tw = box_to_track.get(tuple(w_info['box']))
            if tw:
                w_info['track_id'] = tw['track_id']
                w_info['worker_pk'] = tw.get('worker_pk')
                w_info['worker_code'] = tw.get('worker_id')
                w_info['worker_name'] = tw.get('worker_name') or 'UNIDENTIFIED'
                w_info['recognition_status'] = 'Identified' if tw.get('worker_id') else 'UNKNOWN WORKER'
                w_info['employee_number'] = tw.get('employee_number') or ''
                w_info['identity_confidence'] = tw.get('identity_confidence') or 0.0
                idx_to_track[f"Worker #{w_info['worker_id']}"] = tw

                tw['recognition_status'] = w_info['recognition_status']
                tw['confidence'] = w_info.get('confidence', 0.0)
                tw['compliance_status'] = w_info.get('compliance_status', 'Unverified')
                tw['missing_ppe'] = list(w_info.get('missing_ppe') or [])
                tw['confirmed_violations'] = list(w_info.get('confirmed_violations') or [])
                tw['ppe'] = {k: v.get('display_status', v['status']) for k, v in w_info['ppe'].items()}
                tw['ppe_details'] = w_info['ppe']

        # Re-render frame annotations if any verified worker identity was attached via tracking
        if any(tw.get('worker_id') for tw in tracked_workers):
            base_frame = frame_np.copy()
            if max(base_frame.shape[:2]) > self.detector.max_dim:
                scale = self.detector.max_dim / float(max(base_frame.shape[:2]))
                base_frame = cv2.resize(
                    base_frame,
                    (int(base_frame.shape[1] * scale), int(base_frame.shape[0] * scale)),
                    interpolation=cv2.INTER_AREA,
                )
            ppe_items = [d for d in detections if d['label'] in ('Helmet', 'Safety Vest', 'Gloves', 'Boots')]
            neg_items = [d for d in detections if d['label'].startswith('NO-')]
            machinery = [d for d in detections if 'Machinery' in d['label']]
            hazards_d = [d for d in detections if d['label'] in ('Fire', 'Smoke')]
            self.detector.render_annotations(base_frame, workers_analysis, ppe_items, machinery, hazards_d, neg_items=neg_items)
            annotated_frame = base_frame

        for v in violations:
            tw = idx_to_track.get(v.get('worker_id'))
            if tw:
                v['tracking_id'] = tw['track_id']
                v['worker_pk'] = tw.get('worker_pk')
                v['worker_code'] = tw.get('worker_id') or 'UNIDENTIFIED'
                v['worker_name'] = tw.get('worker_name') or 'UNIDENTIFIED'
                v['employee_number'] = tw.get('employee_number') or ''

        hazards = [d for d in detections if d['label'] in ('Fire', 'Smoke')]
        safety_score = self.calculate_safety_score(workers_analysis, hazards, violations)
        summary = self._build_compliance_summary(workers_analysis, violations)
        elapsed_s = max(0.01, time.perf_counter() - t0)
        ann_h, ann_w = annotated_frame.shape[:2]

        return {
            'annotated_frame': annotated_frame,
            'frame_width': int(ann_w),
            'frame_height': int(ann_h),
            'detections': detections,
            'violations': violations,
            'workers_analysis': workers_analysis,
            'summary': summary,
            'tracked_workers': tracked_workers,
            'active_worker_count': active_count,
            'safety_score': safety_score,
            'processing_status': 'AI Stream Active',
            'processing_fps': round(min(30.0, 1.0 / elapsed_s), 1),
            'stage_diagnostics': stage_diagnostics,
            'model_capabilities': self.detector.supported_capabilities,
            'model_info': {
                'model_name': self.detector.model_name,
                'runtime': getattr(self.detector, 'runtime', 'pytorch'),
                'total_classes': len(self.detector.model_classes),
            },
        }

    def calculate_safety_score(self, workers_analysis, hazards, violations):
        if hazards:
            return 0
        if not workers_analysis:
            return 100

        non_compliant_workers = sum(1 for w in workers_analysis if w['compliance_status'] == 'Non-Compliant')
        total_workers = len(workers_analysis)
        penalty = (non_compliant_workers / total_workers) * 40 + len(violations) * 10
        return max(20, int(100 - penalty))
