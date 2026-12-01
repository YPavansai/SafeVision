import numpy as np


def _compute_iou(box_a, box_b):
    ax1, ay1, ax2, ay2 = box_a
    bx1, by1, bx2, by2 = box_b
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = float((ix2 - ix1) * (iy2 - iy1))
    area_a = max(1.0, float((ax2 - ax1) * (ay2 - ay1)))
    area_b = max(1.0, float((bx2 - bx1) * (by2 - by1)))
    return inter / (area_a + area_b - inter)


class ByteTrackWorkerTracker:
    """
    ByteTrack-style Multi-Worker Tracking & Identity Association Engine.

    - Matches detections across frames using IoU + predicted center proximity
      (two-stage high/low confidence matching).
    - Tracks are strictly scoped to the active camera/session and NEVER treated
      as permanent worker identities.
    - Maintains verified Worker identity associations temporarily while tracking
      persists (surviving brief face occlusion), enforces one-to-one worker-to-track
      uniqueness, expires stale tracks, and keeps uncertain detections UNIDENTIFIED.
    """

    def __init__(self, max_stale_frames=30, identity_ttl_frames=45):
        self.next_track_id = 1
        self.step_count = 0
        self.active_tracks = {}
        self.max_stale_frames = max_stale_frames
        self.identity_ttl_frames = identity_ttl_frames

    def _associate_detections(self, worker_dets, frame_num):
        """Matches current detections to active tracks using combined IoU + distance cost."""
        if not self.active_tracks or not worker_dets:
            return {}, set(range(len(worker_dets)))

        # Sort high-confidence detections first (ByteTrack two-stage order)
        indexed_dets = sorted(
            enumerate(worker_dets),
            key=lambda item: item[1].get('confidence', 0.0),
            reverse=True,
        )

        matched_det_to_track = {}
        used_tracks = set()
        unmatched_dets = set()

        for det_idx, det in indexed_dets:
            x1, y1, x2, y2 = det['box']
            cx = (x1 + x2) / 2.0
            cy = (y1 + y2) / 2.0
            diag = max(40.0, float(np.hypot(x2 - x1, y2 - y1)))

            best_tid = None
            best_score = -1.0

            for tid, tinfo in self.active_tracks.items():
                if tid in used_tracks:
                    continue
                tx1, ty1, tx2, ty2 = tinfo['box']
                vx, vy = tinfo.get('velocity', (0.0, 0.0))
                dt = max(1, min(5, abs(self.step_count - tinfo.get('last_seen_step', self.step_count))))
                pred_box = [tx1 + vx * dt, ty1 + vy * dt, tx2 + vx * dt, ty2 + vy * dt]
                pcx = (pred_box[0] + pred_box[2]) / 2.0
                pcy = (pred_box[1] + pred_box[3]) / 2.0

                iou = _compute_iou(det['box'], pred_box)
                dist = float(np.hypot(cx - pcx, cy - pcy))
                max_dist = max(150.0, diag * 0.85)

                if iou < 0.12 and dist >= max_dist:
                    continue

                dist_score = max(0.0, 1.0 - (dist / max_dist))
                combined = 0.65 * iou + 0.35 * dist_score
                if combined > best_score:
                    best_score = combined
                    best_tid = tid

            if best_tid is not None:
                matched_det_to_track[det_idx] = best_tid
                used_tracks.add(best_tid)
            else:
                unmatched_dets.add(det_idx)

        return matched_det_to_track, unmatched_dets

    def assign_worker_identity(self, numeric_track_id, worker_info, frame_num):
        """
        Associates a verified worker identity with an active track while preventing
        two active tracks from claiming the same registered worker simultaneously.
        """
        if not worker_info or not worker_info.get('worker_id'):
            return

        target_wid = worker_info['worker_id']
        new_conf = float(worker_info.get('confidence', 0.0))

        # Prevent identity conflicts across concurrent tracks
        for tid, tinfo in self.active_tracks.items():
            if tid == numeric_track_id:
                continue
            if tinfo.get('worker_id') == target_wid:
                existing_conf = float(tinfo.get('identity_confidence', 0.0))
                if new_conf >= existing_conf:
                    self.clear_worker_identity(tid, reason='Identity reassigned to higher-confidence face track')
                else:
                    return

        tinfo = self.active_tracks.get(numeric_track_id)
        if tinfo is not None:
            tinfo['worker_pk'] = worker_info.get('worker_pk')
            tinfo['worker_id'] = target_wid
            tinfo['worker_name'] = worker_info.get('worker_name', 'UNIDENTIFIED')
            tinfo['employee_number'] = worker_info.get('employee_number', '')
            tinfo['identity_confidence'] = new_conf
            tinfo['identity_verified_frame'] = frame_num
            tinfo['identity_verified_step'] = self.step_count
            tinfo['recognition_status'] = worker_info.get('recognition_status', 'MATCHED')
            tinfo['recognition_detail'] = worker_info.get('recognition_detail', '')

    def clear_worker_identity(self, numeric_track_id, status='UNKNOWN', reason=''):
        tinfo = self.active_tracks.get(numeric_track_id)
        if tinfo is not None:
            tinfo['worker_pk'] = None
            tinfo['worker_id'] = None
            tinfo['worker_name'] = 'UNIDENTIFIED'
            tinfo['employee_number'] = ''
            tinfo['identity_confidence'] = 0.0
            tinfo['identity_verified_frame'] = -9999
            tinfo['identity_verified_step'] = -9999
            tinfo['recognition_status'] = status
            tinfo['recognition_detail'] = reason

    def set_track_recognition_state(self, numeric_track_id, status, detail=''):
        tinfo = self.active_tracks.get(numeric_track_id)
        if tinfo is not None and not tinfo.get('worker_id'):
            tinfo['recognition_status'] = status
            tinfo['recognition_detail'] = detail

    def update(self, detections, frame_num, workers_analysis=None):
        """Updates worker tracking state with current frame detections."""
        self.step_count += 1
        step = self.step_count
        worker_dets = [d for d in detections if d['label'] == 'Worker']
        current_tracked = []

        status_map = {}
        if workers_analysis:
            for w in workers_analysis:
                status_map[tuple(w['box'])] = w.get('compliance_status', 'Unverified')

        matched_map, _ = self._associate_detections(worker_dets, frame_num)

        for idx, det in enumerate(worker_dets):
            x1, y1, x2, y2 = det['box']
            cx = (x1 + x2) / 2.0
            cy = (y1 + y2) / 2.0

            matched_id = matched_map.get(idx)
            if matched_id is None:
                matched_id = self.next_track_id
                self.next_track_id += 1
                prev = {}
                vx, vy = 0.0, 0.0
                reacquired_gap = 0
                scale_jump = False
            else:
                prev = self.active_tracks.get(matched_id, {})
                px1, py1, px2, py2 = prev.get('box', [x1, y1, x2, y2])
                dt = max(1, abs(step - prev.get('last_seen_step', step)))
                reacquired_gap = max(0, step - prev.get('last_seen_step', step) - 1)
                vx = ((cx - (px1 + px2) / 2.0) / dt) * 0.5
                vy = ((cy - (py1 + py2) / 2.0) / dt) * 0.5
                prev_area = max(1.0, float((px2 - px1) * (py2 - py1)))
                cur_area = max(1.0, float((x2 - x1) * (y2 - y1)))
                area_ratio = max(cur_area / prev_area, prev_area / cur_area)
                scale_jump = area_ratio > 2.2

            c_status = status_map.get(tuple(det['box']), det.get('compliance_status', 'Unverified'))

            # Preserve verified worker identity while within TTL and no large reacquisition gap;
            # never transfer identity blindly after a long disappearance or drastic scale jump.
            id_step = prev.get('identity_verified_step', -9999)
            keep_identity = bool(
                prev.get('worker_id')
                and abs(step - id_step) <= self.identity_ttl_frames
                and reacquired_gap <= 5
                and not scale_jump
            )

            track_state = {
                'box': [x1, y1, x2, y2],
                'last_seen': frame_num,
                'last_seen_step': step,
                'velocity': (vx, vy),
                'status': c_status,
                'worker_pk': prev.get('worker_pk') if keep_identity else None,
                'worker_id': prev.get('worker_id') if keep_identity else None,
                'worker_name': prev.get('worker_name', 'UNIDENTIFIED') if keep_identity else 'UNIDENTIFIED',
                'employee_number': prev.get('employee_number', '') if keep_identity else '',
                'identity_confidence': prev.get('identity_confidence', 0.0) if keep_identity else 0.0,
                'identity_verified_frame': prev.get('identity_verified_frame', -9999) if keep_identity else -9999,
                'identity_verified_step': id_step if keep_identity else -9999,
                'recognition_status': prev.get('recognition_status', 'NO FACE DETECTED') if keep_identity else 'NO FACE DETECTED',
                'recognition_detail': prev.get('recognition_detail', '') if keep_identity else '',
                'force_reverify': bool(reacquired_gap > 1 or scale_jump),
            }
            self.active_tracks[matched_id] = track_state

            current_tracked.append({
                'numeric_track_id': matched_id,
                'track_id': f"W-{matched_id:03d}",
                'box': [x1, y1, x2, y2],
                'confidence': det['confidence'],
                'compliance_status': c_status,
                'worker_pk': track_state['worker_pk'],
                'worker_id': track_state['worker_id'],
                'worker_name': track_state['worker_name'],
                'employee_number': track_state['employee_number'],
                'identity_confidence': track_state['identity_confidence'],
                'recognition_status': track_state['recognition_status'],
                'recognition_detail': track_state['recognition_detail'],
                'force_reverify': track_state['force_reverify'],
            })

        stale_ids = [
            tid for tid, tinfo in self.active_tracks.items()
            if abs(step - tinfo.get('last_seen_step', step)) > self.max_stale_frames
        ]
        for sid in stale_ids:
            del self.active_tracks[sid]

        return current_tracked, len(self.active_tracks)

    def reset(self):
        """Resets tracking state for new video feeds or live sessions."""
        self.next_track_id = 1
        self.step_count = 0
        self.active_tracks.clear()
