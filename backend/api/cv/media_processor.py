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

    @staticmethod
    def _associate_faces_to_boxes(all_faces, worker_boxes):
        """Matches each detected face in `work_frame` coordinates to at most one worker bbox."""
        assigned = {}
        used_faces = set()
        candidates = []

        for f_idx, face in enumerate(all_faces):
            fx, fy, fw, fh = face['box']
            fcx = fx + fw / 2.0
            fcy = fy + fh / 2.0
            f_area = max(1.0, float(fw * fh))
            for b_idx, box in enumerate(worker_boxes):
                wx1, wy1, wx2, wy2 = box
                ww = max(1.0, float(wx2 - wx1))
                wh = max(1.0, float(wy2 - wy1))
                if not ((wx1 - 0.12 * ww) <= fcx <= (wx2 + 0.12 * ww)):
                    continue
                if not ((wy1 - 0.15 * wh) <= fcy <= (wy1 + 0.92 * wh)):
                    continue
                ix1 = max(wx1, fx)
                iy1 = max(wy1, fy)
                ix2 = min(wx2, fx + fw)
                iy2 = min(wy2, fy + fh)
                inter = max(0.0, float(ix2 - ix1)) * max(0.0, float(iy2 - iy1))
                overlap_ratio = inter / f_area
                head_anchor_x = (wx1 + wx2) / 2.0
                head_anchor_y = wy1 + 0.25 * wh
                dist_norm = np.hypot((fcx - head_anchor_x) / ww, (fcy - head_anchor_y) / wh)
                score = overlap_ratio * 2.0 - dist_norm * 0.5
                candidates.append((score, b_idx, f_idx))

        candidates.sort(key=lambda x: x[0], reverse=True)
        for _, b_idx, f_idx in candidates:
            if b_idx in assigned or f_idx in used_faces:
                continue
            assigned[b_idx] = all_faces[f_idx]
            used_faces.add(f_idx)
        return assigned

    @staticmethod
    def _apply_site_assignment(target_dict, worker_id, worker_name, conf_score, worker_site_map=None, selected_site_id=None, selected_site_name=None):
        site_meta = (worker_site_map or {}).get(worker_id) if worker_id else None
        assigned_site_id = site_meta.get('site_id') if site_meta else None
        assigned_site_name = site_meta.get('site_name') if site_meta else None
        assigned_site_code = site_meta.get('site_code') if site_meta else None

        target_dict['assigned_site_id'] = assigned_site_id
        target_dict['assigned_site_name'] = assigned_site_name
        target_dict['assigned_site_code'] = assigned_site_code
        target_dict['site_id'] = selected_site_id or assigned_site_id

        if selected_site_id:
            same_site = bool(
                assigned_site_id and (
                    str(assigned_site_id).lower() == str(selected_site_id).lower()
                    or (selected_site_name and str(assigned_site_name).lower() == str(selected_site_name).lower())
                )
            )
            if same_site:
                target_dict['recognition_status'] = 'MATCHED'
                target_dict['site_assignment_warning'] = False
                target_dict['recognition_detail'] = f"Verified worker assigned to {assigned_site_name or selected_site_name} ({conf_score}%)"
            else:
                target_dict['recognition_status'] = 'SITE ASSIGNMENT WARNING'
                target_dict['site_assignment_warning'] = True
                assigned_label = f"{assigned_site_name} ({assigned_site_id})" if assigned_site_name else 'Unassigned'
                target_dict['recognition_detail'] = (
                    f"Recognized {worker_name} ({worker_id}), assigned to {assigned_label} — not assigned to {selected_site_name or selected_site_id}"
                )
        else:
            target_dict['recognition_status'] = 'MATCHED'
            target_dict['site_assignment_warning'] = False
            target_dict['recognition_detail'] = f"Verified identity match ({conf_score}%)"

    def _evaluate_worker_face_match(
        self,
        raw_frame,
        work_frame,
        box,
        matched_face,
        enrolled_workers,
        threshold=None,
    ):
        """
        Obtains face quality & ArcFace embedding (via full-frame face match or high-res
        generous crop fallback) and returns structured outcome:
        {'status', 'detail', 'worker', 'score', 'quality'}
        """
        face_status = self.face_recognizer.get_model_status() if hasattr(self.face_recognizer, 'get_model_status') else {}
        if not (face_status.get('detector_loaded', True) and face_status.get('arcface_loaded', True)):
            return {
                'status': 'PROCESSING ERROR',
                'detail': 'Face detection or ArcFace encoder failed to initialize.',
                'worker': None,
                'score': 0.0,
            }

        det_details = matched_face
        if det_details is None:
            ann_h, ann_w = work_frame.shape[:2]
            orig_h, orig_w = raw_frame.shape[:2]
            scale_x = orig_w / float(max(1, ann_w))
            scale_y = orig_h / float(max(1, ann_h))
            wx1, wy1, wx2, wy2 = box
            owx1, owy1 = wx1 * scale_x, wy1 * scale_y
            owx2, owy2 = wx2 * scale_x, wy2 * scale_y
            owh = max(1.0, owy2 - owy1)
            oww = max(1.0, owx2 - owx1)
            cx1 = max(0, int(owx1 - 0.12 * oww))
            cx2 = min(orig_w, int(owx2 + 0.12 * oww))
            cy1 = max(0, int(owy1 - 0.12 * owh))
            cy2 = min(orig_h, int(owy1 + 0.88 * owh))
            head_crop = raw_frame[cy1:cy2, cx1:cx2]
            if head_crop.size == 0 or head_crop.shape[0] < 24 or head_crop.shape[1] < 24:
                return {
                    'status': 'NO FACE DETECTED',
                    'detail': 'Worker region too small to extract face.',
                    'worker': None,
                    'score': 0.0,
                }
            det_details = self.face_recognizer.extract_embedding_with_details(head_crop, allow_fallback=False)
            if not det_details:
                diag_res = self.face_recognizer.analyze_face_for_recognition(head_crop, allow_fallback=False)
                err_code = diag_res.get('error_code')
                if err_code in ('EMBEDDING_GENERATION_FAILED', 'RECOGNITION_FAILED'):
                    return {
                        'status': 'PROCESSING ERROR',
                        'detail': diag_res.get('error_detail') or 'Face recognition failed.',
                        'worker': None,
                        'score': 0.0,
                    }
                if err_code == 'FACE_ALIGNMENT_FAILED':
                    return {
                        'status': 'FACE QUALITY LOW',
                        'detail': diag_res.get('error_detail') or 'Face alignment failed.',
                        'worker': None,
                        'score': 0.0,
                    }
                return {
                    'status': 'NO FACE DETECTED',
                    'detail': 'No usable face detected in worker region.',
                    'worker': None,
                    'score': 0.0,
                }

        quality = det_details.get('quality') or {}
        if quality.get('too_small') or not quality.get('liveness_passed', True):
            reasons = quality.get('liveness_reasons') or ['Low facial image quality']
            return {
                'status': 'FACE QUALITY LOW',
                'detail': '; '.join(reasons),
                'worker': None,
                'score': 0.0,
            }

        emb = det_details.get('embedding')
        if not emb:
            return {
                'status': 'PROCESSING ERROR',
                'detail': 'Empty ArcFace embedding generated.',
                'worker': None,
                'score': 0.0,
            }

        if not enrolled_workers:
            return {
                'status': 'UNKNOWN',
                'detail': 'Face detected, but 0 active face-enrolled workers exist in registry.',
                'worker': None,
                'score': 0.0,
            }

        matched, score, match_diag = self.face_recognizer.match_worker_with_diagnostics(
            emb, enrolled_workers, threshold=threshold
        )
        if matched is not None:
            return {
                'status': 'MATCHED',
                'detail': match_diag.get('reason') or 'Verified identity match',
                'worker': matched,
                'score': score,
            }

        return {
            'status': 'UNKNOWN',
            'detail': match_diag.get('reason') or 'Face detected with no reliable registered match.',
            'worker': None,
            'score': score,
        }

    def _associate_worker_faces(
        self,
        frame_np,
        work_frame,
        workers_analysis,
        enrolled_workers,
        threshold=None,
        worker_site_map=None,
        selected_site_id=None,
        selected_site_name=None,
    ):
        if not workers_analysis or frame_np is None or frame_np.size == 0:
            return

        worker_boxes = [w['box'] for w in workers_analysis]
        try:
            all_faces = self.face_recognizer.extract_all_faces(work_frame)
            face_map = self._associate_faces_to_boxes(all_faces, worker_boxes)
        except Exception as exc:
            logger.warning("Full-frame face extraction error (PPE continues): %s", exc)
            for w_info in workers_analysis:
                w_info['recognition_status'] = 'PROCESSING ERROR'
                w_info['recognition_detail'] = str(exc)
            return

        claimed_worker_ids = {}
        for idx, w_info in enumerate(workers_analysis):
            try:
                outcome = self._evaluate_worker_face_match(
                    frame_np, work_frame, w_info['box'], face_map.get(idx), enrolled_workers or [], threshold=threshold
                )
            except Exception as exc:
                logger.warning("Image worker face match failed (PPE continues): %s", exc)
                w_info['recognition_status'] = 'PROCESSING ERROR'
                w_info['recognition_detail'] = str(exc)
                continue

            matched = outcome['worker']
            score = outcome['score']
            if matched is not None:
                prev_claim = claimed_worker_ids.get(matched.worker_id)
                if prev_claim and prev_claim['score'] >= score:
                    w_info['recognition_status'] = 'UNKNOWN'
                    w_info['recognition_detail'] = 'Face score lower than duplicate track claim'
                    continue
                if prev_claim:
                    prev_w = prev_claim['w_info']
                    prev_w['worker_pk'] = None
                    prev_w['worker_code'] = None
                    prev_w['worker_name'] = 'UNIDENTIFIED'
                    prev_w['recognition_status'] = 'UNKNOWN'
                    prev_w['recognition_detail'] = 'Reassigned to higher-confidence face detection'
                    prev_w['employee_number'] = ''
                    prev_w['identity_confidence'] = 0.0
                    prev_w['assigned_site_id'] = None
                    prev_w['assigned_site_name'] = None
                    prev_w['site_assignment_warning'] = False

                claimed_worker_ids[matched.worker_id] = {'score': score, 'w_info': w_info}
                w_info['worker_pk'] = matched.id
                w_info['worker_code'] = matched.worker_id
                w_info['worker_name'] = matched.full_name
                w_info['employee_number'] = matched.employee_number or matched.worker_id
                w_info['identity_confidence'] = score
                self._apply_site_assignment(
                    w_info,
                    matched.worker_id,
                    matched.full_name,
                    score,
                    worker_site_map=worker_site_map,
                    selected_site_id=selected_site_id,
                    selected_site_name=selected_site_name,
                )
            else:
                w_info['recognition_status'] = outcome['status']
                w_info['recognition_detail'] = outcome['detail']
                w_info['site_id'] = selected_site_id

    def process_image(
        self,
        input_path,
        save_output=True,
        confidence_threshold=0.35,
        enrolled_workers=None,
        face_threshold=None,
        worker_site_map=None,
        selected_site_id=None,
        selected_site_name=None,
    ):
        if not os.path.exists(input_path):
            raise FileNotFoundError(f"Image not found at {input_path}")

        img = cv2.imread(input_path)
        if img is None or img.size == 0:
            raise ValueError(f"Could not read image file {os.path.basename(input_path)}")

        annotated_img, detections, violations, workers_analysis = self.detector.detect_image(
            img, confidence_threshold=confidence_threshold
        )

        if workers_analysis:
            ann_h, ann_w = annotated_img.shape[:2]
            work_frame = (
                img if (ann_h == img.shape[0] and ann_w == img.shape[1])
                else cv2.resize(img, (ann_w, ann_h), interpolation=cv2.INTER_AREA)
            )
            self._associate_worker_faces(
                img,
                work_frame,
                workers_analysis,
                enrolled_workers or [],
                threshold=face_threshold,
                worker_site_map=worker_site_map,
                selected_site_id=selected_site_id,
                selected_site_name=selected_site_name,
            )
            for w_info in workers_analysis:
                w_info.setdefault('worker_name', 'UNIDENTIFIED')
                w_info.setdefault('worker_code', None)
                w_info.setdefault('recognition_status', 'NO FACE DETECTED')
                w_info.setdefault('recognition_detail', '')
            if any(w.get('worker_code') for w in workers_analysis):
                annotated_img = work_frame.copy()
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

    def process_video_frame(
        self,
        frame_np,
        frame_num=0,
        confidence_thresh=0.35,
        session_key=None,
        enrolled_workers=None,
        face_threshold=None,
        worker_site_map=None,
        selected_site_id=None,
        selected_site_name=None,
        reset_tracker=False,
    ):
        import time
        t0 = time.perf_counter()
        enrolled_list = list(enrolled_workers or [])
        stage_diagnostics = {
            'yolo': 'pending',
            'tracking': 'pending',
            'face_recognition': 'skipped (0 active enrolled workers)' if not enrolled_list else 'pending',
            'ppe_evaluation': 'pending',
        }

        annotated_frame, detections, violations, workers_analysis = self.detector.detect_image(
            frame_np, confidence_threshold=confidence_thresh
        )
        ann_h, ann_w = annotated_frame.shape[:2]
        orig_h, orig_w = frame_np.shape[:2]
        work_frame = (
            frame_np if (ann_h == orig_h and ann_w == orig_w)
            else cv2.resize(frame_np, (ann_w, ann_h), interpolation=cv2.INTER_AREA)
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
            if reset_tracker:
                tracker.reset()
            tracked_workers, active_count = tracker.update(
                detections, frame_num, workers_analysis=workers_analysis
            )
            stage_diagnostics['tracking'] = f"ok ({active_count} tracks)"
            logger.info("ByteTrack tracking completed: frame=%s active_tracks=%s", frame_num, active_count)

            if tracked_workers:
                tracks_to_verify = []
                for idx, tw in enumerate(tracked_workers):
                    num_tid = tw['numeric_track_id']
                    tinfo = tracker.active_tracks.get(num_tid, {})
                    id_age = abs(tracker.step_count - tinfo.get('identity_verified_step', -9999))
                    need_verify = (
                        (not tw.get('worker_id'))
                        or tw.get('force_reverify')
                        or (id_age >= 15)
                    )
                    if need_verify:
                        tracks_to_verify.append((idx, tw))
                    elif tw.get('worker_id'):
                        face_matched_count += 1
                        self._apply_site_assignment(
                            tw,
                            tw.get('worker_id'),
                            tw.get('worker_name'),
                            tw.get('identity_confidence') or 0.0,
                            worker_site_map=worker_site_map,
                            selected_site_id=selected_site_id,
                            selected_site_name=selected_site_name,
                        )

                face_map = {}
                full_extract_err = None
                if tracks_to_verify:
                    try:
                        all_faces = self.face_recognizer.extract_all_faces(work_frame)
                        verify_boxes = [tw['box'] for _, tw in tracks_to_verify]
                        mapped = self._associate_faces_to_boxes(all_faces, verify_boxes)
                        for sub_idx, (orig_idx, _) in enumerate(tracks_to_verify):
                            if sub_idx in mapped:
                                face_map[orig_idx] = mapped[sub_idx]
                    except Exception as ext_exc:
                        full_extract_err = ext_exc
                        face_failures += len(tracks_to_verify)
                        logger.warning("Full-frame face detection error (PPE continues): %s", ext_exc)

                for orig_idx, tw in tracks_to_verify:
                    num_tid = tw['numeric_track_id']
                    if full_extract_err is not None:
                        tw['recognition_status'] = 'PROCESSING ERROR'
                        tw['recognition_detail'] = str(full_extract_err)
                        tracker.set_track_recognition_state(num_tid, 'PROCESSING ERROR', str(full_extract_err))
                        continue

                    try:
                        outcome = self._evaluate_worker_face_match(
                            frame_np,
                            work_frame,
                            tw['box'],
                            face_map.get(orig_idx),
                            enrolled_list,
                            threshold=face_threshold,
                        )
                    except Exception as face_exc:
                        face_failures += 1
                        tw['recognition_status'] = 'PROCESSING ERROR'
                        tw['recognition_detail'] = str(face_exc)
                        tracker.set_track_recognition_state(num_tid, 'PROCESSING ERROR', str(face_exc))
                        logger.warning("Face recognition failed on track %s (PPE continues): %s", tw.get('track_id'), face_exc)
                        continue

                    matched = outcome['worker']
                    score = outcome['score']
                    if matched is not None:
                        face_matched_count += 1
                        tw['worker_pk'] = matched.id
                        tw['worker_id'] = matched.worker_id
                        tw['worker_name'] = matched.full_name
                        tw['employee_number'] = matched.employee_number or matched.worker_id
                        tw['identity_confidence'] = score
                        self._apply_site_assignment(
                            tw,
                            matched.worker_id,
                            matched.full_name,
                            score,
                            worker_site_map=worker_site_map,
                            selected_site_id=selected_site_id,
                            selected_site_name=selected_site_name,
                        )
                        tracker.assign_worker_identity(
                            num_tid,
                            {
                                'worker_pk': matched.id,
                                'worker_id': matched.worker_id,
                                'worker_name': matched.full_name,
                                'employee_number': matched.employee_number or matched.worker_id,
                                'confidence': score,
                                'recognition_status': tw['recognition_status'],
                                'recognition_detail': tw['recognition_detail'],
                            },
                            frame_num,
                        )
                    else:
                        if outcome['status'] == 'PROCESSING ERROR':
                            face_failures += 1
                        if tw.get('worker_id') and not (tw.get('force_reverify') or outcome['status'] == 'UNKNOWN'):
                            # Preserve valid cached identity when face momentarily turns away (NO FACE / LOW QUALITY)
                            face_matched_count += 1
                            self._apply_site_assignment(
                                tw,
                                tw.get('worker_id'),
                                tw.get('worker_name'),
                                tw.get('identity_confidence') or 0.0,
                                worker_site_map=worker_site_map,
                                selected_site_id=selected_site_id,
                                selected_site_name=selected_site_name,
                            )
                        else:
                            if tw.get('worker_id'):
                                tracker.clear_worker_identity(num_tid, status=outcome['status'], reason=outcome['detail'])
                            else:
                                tracker.set_track_recognition_state(num_tid, outcome['status'], outcome['detail'])
                            tw['worker_pk'] = None
                            tw['worker_id'] = None
                            tw['worker_name'] = 'UNIDENTIFIED'
                            tw['employee_number'] = ''
                            tw['identity_confidence'] = 0.0
                            tw['recognition_status'] = outcome['status']
                            tw['recognition_detail'] = outcome['detail']
                            tw['assigned_site_id'] = None
                            tw['assigned_site_name'] = None
                            tw['site_assignment_warning'] = False
                            tw['site_id'] = selected_site_id

                if face_failures and not face_matched_count:
                    stage_diagnostics['face_recognition'] = f"error ({face_failures} track(s); PPE active)"
                elif not enrolled_list:
                    stage_diagnostics['face_recognition'] = "skipped (0 active enrolled workers)"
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
                w_info['recognition_status'] = tw.get('recognition_status') or ('MATCHED' if tw.get('worker_id') else 'NO FACE DETECTED')
                w_info['recognition_detail'] = tw.get('recognition_detail') or ''
                w_info['employee_number'] = tw.get('employee_number') or ''
                w_info['identity_confidence'] = tw.get('identity_confidence') or 0.0
                w_info['assigned_site_id'] = tw.get('assigned_site_id')
                w_info['assigned_site_name'] = tw.get('assigned_site_name')
                w_info['site_assignment_warning'] = bool(tw.get('site_assignment_warning'))
                w_info['site_id'] = tw.get('site_id') or selected_site_id
                idx_to_track[f"Worker #{w_info['worker_id']}"] = tw

                tw['recognition_status'] = w_info['recognition_status']
                tw['recognition_detail'] = w_info['recognition_detail']
                tw['confidence'] = w_info.get('confidence', 0.0)
                tw['compliance_status'] = w_info.get('compliance_status', 'Unverified')
                tw['missing_ppe'] = list(w_info.get('missing_ppe') or [])
                tw['confirmed_violations'] = list(w_info.get('confirmed_violations') or [])
                tw['ppe'] = {k: v.get('display_status', v['status']) for k, v in w_info['ppe'].items()}
                tw['ppe_details'] = w_info['ppe']
                tw['site_id'] = w_info.get('site_id')

        # Re-render frame annotations if any verified worker identity was attached via tracking
        if any(tw.get('worker_id') for tw in tracked_workers):
            base_frame = work_frame.copy()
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
