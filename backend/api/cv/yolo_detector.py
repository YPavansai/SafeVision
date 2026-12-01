import ast
import cv2
import importlib.util
import logging
import numpy as np
import os
import threading
from django.conf import settings

logger = logging.getLogger('safevision.ai')

_MODEL_LOAD_LOCK = threading.Lock()
_SHARED_MODELS = {}
_DEFAULT_CONCURRENT = 1 if os.environ.get('RENDER') else 2
_MAX_CONCURRENT = max(1, int(os.environ.get('AI_MAX_CONCURRENT_INFERENCE', _DEFAULT_CONCURRENT)))
_INFERENCE_TIMEOUT = max(5, int(os.environ.get('AI_INFERENCE_TIMEOUT', 30)))
_INFERENCE_SEMAPHORE = threading.BoundedSemaphore(value=_MAX_CONCURRENT)

_DEFAULT_PPE_CLASSES = {
    0: 'Boots',
    1: 'Ear-Protection',
    2: 'Glass',
    3: 'Glove',
    4: 'Hard_hat',
    5: 'Mask',
    6: 'No-Boots',
    7: 'No-Ear-Protection',
    8: 'No-Glass',
    9: 'No-Glove',
    10: 'No-Helmet',
    11: 'No-Mask',
    12: 'No-Vest',
    13: 'Worker',
    14: 'Vest',
    15: 'Circular_Saw',
    16: 'Fire_Extinguisher',
    17: 'Fire_prevention_Net',
    18: 'Welding_Equipment',
}


class SafetyYOLOv8Detector:
    """
    SafeVision Production YOLOv8 Safety Detector & PPE Association Engine.

    - Inspects loaded weights dynamically to determine natively supported classes.
    - Supports both positive PPE detections (Helmet, Safety Vest, Gloves, Boots)
      and explicit negative violation classes (NO-Hardhat, NO-Safety Vest, etc.).
    - Associates PPE items to individual worker bounding boxes anatomically,
      handling boundary truncation & inter-worker occlusion as Needs Review / Uncertain.
    - Never fabricates violations for classes unsupported by loaded weights.
    """

    WORKER_NAMES = {'person', 'human', 'worker', 'pedestrian'}
    HELMET_NAMES = {'helmet', 'hard hat', 'hard_hat', 'hardhat', 'safety helmet', 'safety-helmet', 'safety_helmet'}
    VEST_NAMES = {'vest', 'safety vest', 'safety-vest', 'safety_vest', 'reflective vest', 'high-vis vest', 'high-visibility vest'}
    GLOVES_NAMES = {'glove', 'gloves', 'safety glove', 'safety gloves', 'safety-gloves', 'work glove', 'work gloves', 'protective gloves'}
    BOOTS_NAMES = {'boot', 'boots', 'shoe', 'shoes', 'safety boot', 'safety boots', 'safety-boots', 'work boot', 'work boots', 'steel-toe boot', 'steel-toe boots'}
    NO_HELMET_NAMES = {'no-hardhat', 'no hardhat', 'no-helmet', 'no helmet', 'no_helmet', 'without_helmet', 'head'}
    NO_VEST_NAMES = {'no-safety vest', 'no safety vest', 'no-vest', 'no vest', 'no_vest', 'without_vest'}
    NO_GLOVES_NAMES = {'no-glove', 'no-gloves', 'no gloves', 'no_gloves', 'no-safety gloves'}
    NO_BOOTS_NAMES = {'no-boot', 'no-boots', 'no boots', 'no_boots', 'no-safety boots'}
    MACHINERY_NAMES = {'truck', 'car', 'bus', 'train', 'machinery', 'excavator', 'crane', 'forklift', 'bulldozer', 'tractor', 'cement mixer'}
    FIRE_NAMES = {'fire', 'flame', 'blaze'}
    SMOKE_NAMES = {'smoke'}

    COCO_EXCLUSIONS = {'baseball glove', 'fire hydrant'}

    def __init__(self, model_name=None):
        base_dir = getattr(settings, 'BASE_DIR', None) if settings.configured else None
        if not base_dir:
            base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

        if model_name is None:
            env_model = os.environ.get('YOLO_MODEL_PATH', '').strip()
            if env_model:
                model_name = env_model
            else:
                has_ort = importlib.util.find_spec('onnxruntime') is not None
                candidates = ('ppe_yolov8.onnx', 'ppe_yolov8.pt', 'best.pt', 'yolov8n.pt') if has_ort else ('ppe_yolov8.pt', 'best.pt', 'yolov8n.pt')
                for candidate in candidates:
                    cand_path = os.path.join(base_dir, candidate)
                    if os.path.exists(cand_path):
                        model_name = cand_path
                        break
                if model_name is None:
                    model_name = 'yolov8n.pt'

        if not os.path.isabs(model_name):
            resolved = os.path.join(base_dir, model_name)
            self.model_path = resolved if os.path.exists(resolved) else model_name
        else:
            self.model_path = model_name

        self.model_name = os.path.basename(self.model_path)
        self.yolo = None
        self.runtime = 'onnxruntime' if self.model_path.lower().endswith('.onnx') else 'pytorch'
        self._onnx_input_name = 'images'
        self._onnx_input_hw = (640, 640)
        self.device = 'cpu'
        self.model_classes = {}
        self.class_map = {}
        self.negative_class_map = {}
        self.init_error = None
        self.imgsz = int(os.environ.get('AI_IMAGE_SIZE', 640))
        self.max_dim = int(os.environ.get('AI_MAX_IMAGE_DIM', 1280))
        self.supported_capabilities = {
            'worker': False,
            'helmet': False,
            'safety_vest': False,
            'gloves': False,
            'boots': False,
            'machinery': False,
            'fire': False,
            'smoke': False,
        }

        self._load_model_singleton()

    def _load_model_singleton(self):
        """Loads YOLOv8 weights once per process (thread-safe) to prevent duplicate RAM/VRAM allocation."""
        with _MODEL_LOAD_LOCK:
            if self.model_path in _SHARED_MODELS:
                cached = _SHARED_MODELS[self.model_path]
                self.yolo = cached['yolo']
                self.runtime = cached['runtime']
                self.device = cached['device']
                self._onnx_input_name = cached.get('onnx_input_name', 'images')
                self._onnx_input_hw = cached.get('onnx_input_hw', (640, 640))
                self.model_classes = dict(cached['classes'])
                self._verify_class_capabilities()
                return

            if self.model_path.lower().endswith('.onnx'):
                try:
                    import onnxruntime as ort
                    sess_opts = ort.SessionOptions()
                    sess_opts.intra_op_num_threads = max(1, int(os.environ.get('TORCH_NUM_THREADS', 2)))
                    sess_opts.inter_op_num_threads = 1
                    sess = ort.InferenceSession(
                        self.model_path,
                        sess_options=sess_opts,
                        providers=['CPUExecutionProvider'],
                    )
                    inp = sess.get_inputs()[0]
                    input_name = inp.name
                    ishape = inp.shape
                    in_h = int(ishape[2]) if len(ishape) >= 4 and isinstance(ishape[2], int) else self.imgsz
                    in_w = int(ishape[3]) if len(ishape) >= 4 and isinstance(ishape[3], int) else self.imgsz

                    meta = sess.get_modelmeta().custom_metadata_map or {}
                    classes = dict(_DEFAULT_PPE_CLASSES)
                    if 'names' in meta:
                        parsed = ast.literal_eval(meta['names'])
                        if isinstance(parsed, dict) and parsed:
                            classes = {int(k): str(v) for k, v in parsed.items()}

                    _SHARED_MODELS[self.model_path] = {
                        'yolo': sess,
                        'runtime': 'onnxruntime',
                        'device': 'cpu',
                        'onnx_input_name': input_name,
                        'onnx_input_hw': (in_h, in_w),
                        'classes': classes,
                    }
                    self.yolo = sess
                    self.runtime = 'onnxruntime'
                    self.device = 'cpu'
                    self._onnx_input_name = input_name
                    self._onnx_input_hw = (in_h, in_w)
                    self.model_classes = classes
                    self._verify_class_capabilities()
                    logger.info(
                        "Loaded ONNX YOLO model '%s' on cpu via onnxruntime (%d classes, input=%sx%s)",
                        self.model_name, len(self.model_classes), in_w, in_h
                    )
                    return
                except Exception as onnx_exc:
                    pt_fallback = self.model_path[:-5] + '.pt'
                    logger.warning("ONNX load failed for '%s' (%s); checking PyTorch fallback", self.model_path, onnx_exc)
                    if os.path.exists(pt_fallback):
                        self.model_path = pt_fallback
                        self.model_name = os.path.basename(pt_fallback)
                    else:
                        self.init_error = str(onnx_exc)
                        return

            try:
                from ultralytics import YOLO
                import torch
                torch.set_num_threads(max(1, int(os.environ.get('TORCH_NUM_THREADS', 2))))
                self.device = 'cuda' if torch.cuda.is_available() else 'cpu'
                yolo_instance = YOLO(self.model_path)
                classes = dict(yolo_instance.names)
                dummy = np.zeros((320, 320, 3), dtype=np.uint8)
                with torch.no_grad():
                    yolo_instance(dummy, verbose=False, imgsz=320, device=self.device)

                _SHARED_MODELS[self.model_path] = {
                    'yolo': yolo_instance,
                    'runtime': 'pytorch',
                    'device': self.device,
                    'classes': classes,
                }
                self.yolo = yolo_instance
                self.runtime = 'pytorch'
                self.model_classes = classes
                self._verify_class_capabilities()
                logger.info(
                    "Loaded YOLO model '%s' on %s (%d classes)",
                    self.model_name, self.device, len(self.model_classes)
                )
            except Exception as exc:
                self.init_error = str(exc)
                logger.error("YOLO model initialization failed for '%s': %s", self.model_path, exc)

    def _verify_class_capabilities(self):
        """Inspects actual model class names and maps them to safety domain labels."""
        self.class_map = {}
        self.negative_class_map = {}
        for k in self.supported_capabilities:
            self.supported_capabilities[k] = False

        for cls_id, raw_name in self.model_classes.items():
            name_lower = raw_name.lower().strip()
            if name_lower in self.COCO_EXCLUSIONS:
                continue

            if name_lower in self.WORKER_NAMES:
                self.class_map[cls_id] = 'Worker'
                self.supported_capabilities['worker'] = True
            elif name_lower in self.HELMET_NAMES:
                self.class_map[cls_id] = 'Helmet'
                self.supported_capabilities['helmet'] = True
            elif name_lower in self.VEST_NAMES:
                self.class_map[cls_id] = 'Safety Vest'
                self.supported_capabilities['safety_vest'] = True
            elif name_lower in self.GLOVES_NAMES:
                self.class_map[cls_id] = 'Gloves'
                self.supported_capabilities['gloves'] = True
            elif name_lower in self.BOOTS_NAMES:
                self.class_map[cls_id] = 'Boots'
                self.supported_capabilities['boots'] = True
            elif name_lower in self.NO_HELMET_NAMES:
                self.negative_class_map[cls_id] = 'NO-Helmet'
                self.supported_capabilities['helmet'] = True
            elif name_lower in self.NO_VEST_NAMES:
                self.negative_class_map[cls_id] = 'NO-Safety Vest'
                self.supported_capabilities['safety_vest'] = True
            elif name_lower in self.NO_GLOVES_NAMES:
                self.negative_class_map[cls_id] = 'NO-Gloves'
                self.supported_capabilities['gloves'] = True
            elif name_lower in self.NO_BOOTS_NAMES:
                self.negative_class_map[cls_id] = 'NO-Boots'
                self.supported_capabilities['boots'] = True
            elif name_lower in self.MACHINERY_NAMES:
                self.class_map[cls_id] = f"Machinery ({raw_name.capitalize()})"
                self.supported_capabilities['machinery'] = True
            elif name_lower in self.FIRE_NAMES:
                self.class_map[cls_id] = 'Fire'
                self.supported_capabilities['fire'] = True
            elif name_lower in self.SMOKE_NAMES:
                self.class_map[cls_id] = 'Smoke'
                self.supported_capabilities['smoke'] = True

    def _append_raw_detection(self, raw_detections, cls_id, conf, x1, y1, x2, y2, w, h, ppe_conf_threshold, worker_conf_threshold, names_lookup=None):
        """Clips bounding coordinates, maps labels, applies domain confidence threshold, and appends detection."""
        x1 = max(0, min(w - 1, int(x1)))
        y1 = max(0, min(h - 1, int(y1)))
        x2 = max(0, min(w - 1, int(x2)))
        y2 = max(0, min(h - 1, int(y2)))
        if x2 <= x1 or y2 <= y1:
            return

        if cls_id in self.class_map:
            label = self.class_map[cls_id]
        elif cls_id in self.negative_class_map:
            label = self.negative_class_map[cls_id]
        elif names_lookup and cls_id in names_lookup:
            label = str(names_lookup[cls_id]).capitalize()
        else:
            label = str(self.model_classes.get(cls_id, cls_id)).capitalize()

        is_ppe_signal = label in ('Helmet', 'Safety Vest', 'Gloves', 'Boots') or label.startswith('NO-')
        required_conf = ppe_conf_threshold if is_ppe_signal else float(worker_conf_threshold)
        if conf < required_conf:
            return

        raw_detections.append({
            'cls_id': cls_id,
            'label': label,
            'confidence': round(conf * 100, 1),
            'box': [x1, y1, x2, y2],
        })

    def _run_onnx_boxes(self, image_np, infer_conf):
        """Executes YOLOv8 ONNX inference via ONNXRuntime with letterbox preprocessing and class-aware NMS."""
        in_h, in_w = self._onnx_input_hw
        ih, iw = image_np.shape[:2]
        scale = min(in_w / float(iw), in_h / float(ih))
        nw, nh = int(round(iw * scale)), int(round(ih * scale))
        dw, dh = (in_w - nw) // 2, (in_h - nh) // 2

        canvas = np.full((in_h, in_w, 3), 114, dtype=np.uint8)
        canvas[dh:dh + nh, dw:dw + nw] = cv2.resize(image_np, (nw, nh), interpolation=cv2.INTER_LINEAR)
        blob = np.ascontiguousarray(canvas[:, :, ::-1].transpose(2, 0, 1))[None].astype(np.float32) * (1.0 / 255.0)

        outputs = self.yolo.run(None, {self._onnx_input_name: blob})[0][0]
        preds = outputs.T
        if preds.size == 0 or preds.shape[1] <= 4:
            return []

        class_scores = preds[:, 4:]
        scores = class_scores.max(axis=1)
        cids = class_scores.argmax(axis=1)
        mask = scores >= infer_conf
        if not np.any(mask):
            return []

        sel_boxes = preds[mask, :4]
        sel_scores = scores[mask]
        sel_cids = cids[mask]

        xywh_orig = []
        xywh_nms = []
        for (cx, cy, bw, bh), cid in zip(sel_boxes, sel_cids):
            x1 = (cx - bw * 0.5 - dw) / scale
            y1 = (cy - bh * 0.5 - dh) / scale
            ow = bw / scale
            oh = bh / scale
            xywh_orig.append((x1, y1, ow, oh))
            offset = int(cid) * 4096.0
            xywh_nms.append([x1 + offset, y1 + offset, ow, oh])

        idxs = cv2.dnn.NMSBoxes(xywh_nms, sel_scores.tolist(), float(infer_conf), 0.45)
        if len(idxs) == 0:
            return []

        final = []
        for k in np.array(idxs).flatten():
            x1, y1, ow, oh = xywh_orig[k]
            final.append((int(sel_cids[k]), float(sel_scores[k]), x1, y1, x1 + ow, y1 + oh))
        return final

    def detect_image(self, image_np, confidence_threshold=0.35):
        """Runs genuine YOLOv8 inference, PPE association, compliance evaluation, and rendering."""
        if image_np is None or image_np.size == 0:
            return image_np, [], [], []

        h, w = image_np.shape[:2]
        if max(h, w) > self.max_dim:
            scale = self.max_dim / float(max(h, w))
            image_np = cv2.resize(image_np, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
            h, w = image_np.shape[:2]

        annotated_img = image_np.copy()
        raw_detections = []

        if self.yolo is None:
            raise RuntimeError(self.init_error or "YOLOv8 model is not initialized.")

        acquired = _INFERENCE_SEMAPHORE.acquire(timeout=_INFERENCE_TIMEOUT)
        if not acquired:
            raise TimeoutError("AI inference queue is busy. Please retry shortly.")

        infer_conf = min(0.28, float(confidence_threshold))
        ppe_conf_threshold = min(0.30, float(confidence_threshold))

        try:
            if self.runtime == 'onnxruntime':
                for cls_id, conf, x1, y1, x2, y2 in self._run_onnx_boxes(image_np, infer_conf):
                    self._append_raw_detection(
                        raw_detections, cls_id, conf, x1, y1, x2, y2, w, h,
                        ppe_conf_threshold, confidence_threshold
                    )
            else:
                import torch
                with torch.no_grad():
                    results = self.yolo(
                        image_np,
                        verbose=False,
                        conf=infer_conf,
                        imgsz=self.imgsz,
                        device=self.device,
                    )[0]
                for box in results.boxes:
                    cls_id = int(box.cls[0])
                    conf = float(box.conf[0])
                    x1, y1, x2, y2 = map(int, box.xyxy[0])
                    self._append_raw_detection(
                        raw_detections, cls_id, conf, x1, y1, x2, y2, w, h,
                        ppe_conf_threshold, confidence_threshold, names_lookup=results.names
                    )
        except Exception as ex:
            logger.error("YOLO inference error: %s", ex)
            raise
        finally:
            if self.runtime != 'onnxruntime':
                try:
                    import torch
                    if self.device == 'cuda' and torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except Exception:
                    pass
            _INFERENCE_SEMAPHORE.release()

        workers = [d for d in raw_detections if d['label'] == 'Worker']
        ppe_items = [d for d in raw_detections if d['label'] in ('Helmet', 'Safety Vest', 'Gloves', 'Boots')]
        neg_items = [d for d in raw_detections if d['label'].startswith('NO-')]
        machinery = [d for d in raw_detections if 'Machinery' in d['label']]
        hazards = [d for d in raw_detections if d['label'] in ('Fire', 'Smoke')]

        workers_analysis = self.associate_ppe_to_workers(
            workers, ppe_items, img_shape=(h, w), negative_ppe_items=neg_items
        )
        violations = self.evaluate_safety_violations(workers_analysis, hazards)
        self.render_annotations(annotated_img, workers_analysis, ppe_items, machinery, hazards, neg_items=neg_items)

        display_detections = []
        for w_info in workers_analysis:
            display_detections.append({
                'label': 'Worker',
                'confidence': w_info['confidence'],
                'box': w_info['box'],
                'compliance_status': w_info['compliance_status'],
            })
        for item in ppe_items + neg_items + machinery + hazards:
            display_detections.append({
                'label': item['label'],
                'confidence': item['confidence'],
                'box': item['box'],
            })

        return annotated_img, display_detections, violations, workers_analysis

    @staticmethod
    def _region_occluded_by_other_worker(region, worker_idx, all_workers):
        """Checks if another overlapping worker box heavily occludes the anatomical region."""
        rx1, ry1, rx2, ry2 = region
        r_area = max(1.0, float((rx2 - rx1) * (ry2 - ry1)))
        for o_idx, other in enumerate(all_workers):
            if o_idx == worker_idx:
                continue
            ox1, oy1, ox2, oy2 = other['box']
            ix1 = max(rx1, ox1)
            iy1 = max(ry1, oy1)
            ix2 = min(rx2, ox2)
            iy2 = min(ry2, oy2)
            if ix2 > ix1 and iy2 > iy1:
                if ((ix2 - ix1) * (iy2 - iy1)) / r_area >= 0.55:
                    return True
        return False

    def associate_ppe_to_workers(self, workers, ppe_items, img_shape, negative_ppe_items=None):
        """Associates positive & negative PPE detections with each worker and flags occluded regions as Uncertain."""
        h, w = img_shape
        analyzed_workers = []
        negative_ppe_items = negative_ppe_items or []

        available_helmets = [p for p in ppe_items if p['label'] == 'Helmet']
        available_vests = [p for p in ppe_items if p['label'] == 'Safety Vest']
        available_gloves = [p for p in ppe_items if p['label'] == 'Gloves']
        available_boots = [p for p in ppe_items if p['label'] == 'Boots']

        neg_helmets = [p for p in negative_ppe_items if p['label'] == 'NO-Helmet']
        neg_vests = [p for p in negative_ppe_items if p['label'] == 'NO-Safety Vest']
        neg_gloves = [p for p in negative_ppe_items if p['label'] == 'NO-Gloves']
        neg_boots = [p for p in negative_ppe_items if p['label'] == 'NO-Boots']

        for idx, worker in enumerate(workers):
            wx1, wy1, wx2, wy2 = worker['box']
            ww = max(1, wx2 - wx1)
            wh = max(1, wy2 - wy1)

            head_region = [wx1 - 0.10 * ww, wy1 - 0.05 * wh, wx2 + 0.10 * ww, wy1 + 0.32 * wh]
            torso_region = [wx1, wy1 + 0.20 * wh, wx2, wy1 + 0.70 * wh]
            hands_region = [wx1 - 0.15 * ww, wy1 + 0.40 * wh, wx2 + 0.15 * ww, wy1 + 0.85 * wh]
            feet_region = [wx1, wy1 + 0.70 * wh, wx2, wy2 + 0.05 * wh]

            head_truncated = (wy1 <= 2 or head_region[1] < 0 or wh < 55)
            torso_truncated = (wy1 <= 2 and wy2 <= 60) or (torso_region[3] >= h - 1 and wy2 >= h - 2 and wh < 80)
            hands_truncated = (wx1 <= 3 or wx2 >= w - 3 or hands_region[3] >= h - 3 or wy2 >= h - 3)
            feet_truncated = (wy2 >= h - 3 or feet_region[3] >= h - 2)
            too_small_crop = (ww < 28 or wh < 50)

            matched_helmet = self._find_best_match(head_region, available_helmets)
            matched_vest = self._find_best_match(torso_region, available_vests)
            matched_gloves = self._find_best_match(hands_region, available_gloves)
            matched_boots = self._find_best_match(feet_region, available_boots)

            explicit_no_helmet = self._find_best_match(head_region, neg_helmets)
            explicit_no_vest = self._find_best_match(torso_region, neg_vests)
            explicit_no_gloves = self._find_best_match(hands_region, neg_gloves)
            explicit_no_boots = self._find_best_match(feet_region, neg_boots)

            explicit_neg_labels = set(self.negative_class_map.values())
            explicit_neg_trained_map = {
                'helmet': 'NO-Helmet' in explicit_neg_labels,
                'safety_vest': 'NO-Safety Vest' in explicit_neg_labels,
                'gloves': 'NO-Gloves' in explicit_neg_labels,
                'boots': 'NO-Boots' in explicit_neg_labels,
            }

            worker_ppe = {}

            def _eval_part(cap_key, matched_pos, matched_neg, region, truncated, item_label):
                if not self.supported_capabilities[cap_key]:
                    return {
                        'status': 'Unverified',
                        'display_status': 'UNKNOWN',
                        'detail': f"{item_label} detection unsupported by loaded '{self.model_name}' weights",
                        'detection': None,
                    }
                if matched_pos and not matched_neg:
                    return {
                        'status': 'Compliant',
                        'display_status': 'PRESENT',
                        'detail': f"Worn ({matched_pos['confidence']}%)",
                        'detection': matched_pos,
                    }
                if matched_neg:
                    return {
                        'status': 'Missing',
                        'display_status': 'MISSING',
                        'detail': f"Confirmed missing ({matched_neg['confidence']}%)",
                        'detection': matched_neg,
                    }
                if truncated or too_small_crop or self._region_occluded_by_other_worker(region, idx, workers):
                    return {
                        'status': 'Uncertain',
                        'display_status': 'UNKNOWN',
                        'detail': 'Region hidden, truncated, or occluded — cannot evaluate reliably',
                        'detection': None,
                    }
                if cap_key in ('gloves', 'boots') and explicit_neg_trained_map.get(cap_key, False):
                    return {
                        'status': 'Uncertain',
                        'display_status': 'UNKNOWN',
                        'detail': f"{item_label} visibility uncertain — neither worn nor missing cue detected",
                        'detection': None,
                    }
                return {
                    'status': 'Missing',
                    'display_status': 'MISSING',
                    'detail': f"No {item_label.lower()} detected in visible region",
                    'detection': None,
                }

            worker_ppe['helmet'] = _eval_part('helmet', matched_helmet, explicit_no_helmet, head_region, head_truncated, 'Helmet')
            worker_ppe['vest'] = _eval_part('safety_vest', matched_vest, explicit_no_vest, torso_region, torso_truncated, 'Safety Vest')
            worker_ppe['gloves'] = _eval_part('gloves', matched_gloves, explicit_no_gloves, hands_region, hands_truncated, 'Gloves')
            worker_ppe['boots'] = _eval_part('boots', matched_boots, explicit_no_boots, feet_region, feet_truncated, 'Boots')

            has_missing = any(item['status'] == 'Missing' for item in worker_ppe.values())
            has_uncertain = any(item['status'] == 'Uncertain' for item in worker_ppe.values())
            supported_items = [item for item in worker_ppe.values() if item['status'] != 'Unverified']

            if has_missing:
                compliance_status = 'Non-Compliant'
            elif supported_items and all(item['status'] == 'Compliant' for item in supported_items) and not has_uncertain:
                compliance_status = 'Compliant'
            elif supported_items and has_uncertain:
                compliance_status = 'Needs Review'
            else:
                compliance_status = 'Unverified'

            ppe_label_map = {
                'helmet': ('Safety Helmet', 'Missing Safety Helmet'),
                'vest': ('Safety Vest', 'Missing Safety Vest'),
                'gloves': ('Gloves', 'Missing Safety Gloves'),
                'boots': ('Safety Boots', 'Missing Safety Boots'),
            }
            missing_ppe = [ppe_label_map[k][0] for k, item in worker_ppe.items() if item['status'] == 'Missing']
            confirmed_violations = [ppe_label_map[k][1] for k, item in worker_ppe.items() if item['status'] == 'Missing']

            analyzed_workers.append({
                'worker_id': idx + 1,
                'box': [wx1, wy1, wx2, wy2],
                'confidence': worker['confidence'],
                'compliance_status': compliance_status,
                'recognition_status': 'UNKNOWN WORKER',
                'ppe': worker_ppe,
                'missing_ppe': missing_ppe,
                'confirmed_violations': confirmed_violations,
            })

        return analyzed_workers

    def _find_best_match(self, region, candidate_list):
        """Finds candidate PPE whose IoA with target region is highest (>= 0.35)."""
        rx1, ry1, rx2, ry2 = region
        best_cand = None
        best_score = 0.0

        for cand in candidate_list:
            cx1, cy1, cx2, cy2 = cand['box']
            c_area = max(1, (cx2 - cx1) * (cy2 - cy1))
            ix1, iy1 = max(rx1, cx1), max(ry1, cy1)
            ix2, iy2 = min(rx2, cx2), min(ry2, cy2)

            if ix2 > ix1 and iy2 > iy1:
                inter_area = (ix2 - ix1) * (iy2 - iy1)
                ioa = inter_area / float(c_area)
                center_x = (cx1 + cx2) / 2.0
                center_y = (cy1 + cy2) / 2.0
                inside_region = (rx1 <= center_x <= rx2 and ry1 <= center_y <= ry2)

                score = ioa + (0.5 if inside_region else 0.0)
                if (ioa >= 0.35 or inside_region) and score > best_score:
                    best_score = score
                    best_cand = cand

        return best_cand

    def evaluate_safety_violations(self, analyzed_workers, hazards):
        """Generates violations strictly for confirmed Missing PPE or Fire/Smoke hazards."""
        violations = []
        for w in analyzed_workers:
            wid = w['worker_id']
            w_conf = w.get('confidence', 85.0)
            if w['ppe']['helmet']['status'] == 'Missing':
                det = w['ppe']['helmet'].get('detection')
                violations.append({
                    'type': 'Helmet Missing',
                    'worker_id': f"Worker #{wid}",
                    'severity': 'High',
                    'confidence': det['confidence'] if det else w_conf,
                    'detail': f"Worker #{wid} detected without required safety helmet",
                })
            if w['ppe']['vest']['status'] == 'Missing':
                det = w['ppe']['vest'].get('detection')
                violations.append({
                    'type': 'Safety Vest Missing',
                    'worker_id': f"Worker #{wid}",
                    'severity': 'High',
                    'confidence': det['confidence'] if det else w_conf,
                    'detail': f"Worker #{wid} detected without required safety vest",
                })
            if w['ppe']['gloves']['status'] == 'Missing':
                det = w['ppe']['gloves'].get('detection')
                violations.append({
                    'type': 'Gloves Missing',
                    'worker_id': f"Worker #{wid}",
                    'severity': 'Medium',
                    'confidence': det['confidence'] if det else w_conf,
                    'detail': f"Worker #{wid} detected without safety gloves",
                })
            if w['ppe']['boots']['status'] == 'Missing':
                det = w['ppe']['boots'].get('detection')
                violations.append({
                    'type': 'Boots Missing',
                    'worker_id': f"Worker #{wid}",
                    'severity': 'Medium',
                    'confidence': det['confidence'] if det else w_conf,
                    'detail': f"Worker #{wid} detected without safety boots",
                })

        for hz in hazards:
            violations.append({
                'type': f"{hz['label']} Hazard",
                'worker_id': 'Site Wide',
                'severity': 'Critical',
                'confidence': hz.get('confidence', 90.0),
                'detail': f"Critical {hz['label'].lower()} hazard detected ({hz['confidence']}%)",
            })

        return violations

    def render_annotations(self, img, workers_analysis, ppe_items, machinery, hazards, neg_items=None):
        """Renders GREEN (Compliant), RED (Violation), and YELLOW (Uncertain/Needs Review) boxes."""
        h, w = img.shape[:2]
        neg_items = neg_items or []

        for w_info in workers_analysis:
            x1, y1, x2, y2 = w_info['box']
            status = w_info['compliance_status']
            conf = w_info['confidence']
            wid = w_info['worker_id']

            if status == 'Compliant':
                color = (0, 220, 110)   # GREEN
            elif status == 'Non-Compliant':
                color = (0, 0, 255)     # RED
            else:
                color = (0, 215, 255)   # YELLOW

            cv2.rectangle(img, (x1, y1), (x2, y2), color, 2)

            w_label = w_info.get('worker_name')
            rec_stat = w_info.get('recognition_status', '')
            if w_label and w_label != 'UNIDENTIFIED' and w_info.get('worker_code'):
                site_warn = ' [SITE WARN]' if w_info.get('site_assignment_warning') else ''
                badge_text = f"{w_label} ({w_info['worker_code']}){site_warn} | {conf}%"
            elif rec_stat in ('NO FACE DETECTED', 'FACE QUALITY LOW', 'PROCESSING ERROR'):
                badge_text = f"{rec_stat} [{w_info.get('track_id') or f'#{wid}'}] | {conf}%"
            elif w_info.get('track_id'):
                badge_text = f"UNKNOWN WORKER [{w_info['track_id']}] | {conf}%"
            else:
                badge_text = f"UNKNOWN WORKER #{wid} | {conf}%"
            badge_text += f" [{status}]"

            (tw, _), _ = cv2.getTextSize(badge_text, cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
            by1 = max(0, y1 - 22)
            by2 = max(22, y1)
            bx2 = min(w - 1, x1 + tw + 10)
            cv2.rectangle(img, (x1, by1), (bx2, by2), color, -1)
            txt_color = (255, 255, 255) if status == 'Non-Compliant' else (0, 0, 0)
            cv2.putText(img, badge_text, (x1 + 4, max(16, y1 - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, txt_color, 1, cv2.LINE_AA)

            # Render missing PPE / violation label below top box edge when missing items are confirmed
            missing_list = w_info.get('missing_ppe') or []
            if missing_list:
                short_names = [m.replace('Safety ', '') for m in missing_list]
                vio_text = "Missing: " + ", ".join(short_names)
                (vw, _), _ = cv2.getTextSize(vio_text, cv2.FONT_HERSHEY_SIMPLEX, 0.42, 1)
                vy1 = min(h - 20, by2 + 2)
                vy2 = min(h - 1, vy1 + 18)
                vx2 = min(w - 1, x1 + vw + 10)
                cv2.rectangle(img, (x1, vy1), (vx2, vy2), (0, 0, 220), -1)
                cv2.putText(img, vio_text, (x1 + 4, vy2 - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (255, 255, 255), 1, cv2.LINE_AA)

        for ppe in ppe_items:
            x1, y1, x2, y2 = ppe['box']
            color = (0, 220, 110)
            cv2.rectangle(img, (x1, y1), (x2, y2), color, 2)
            badge_text = f"{ppe['label']} | {ppe['confidence']}%"
            (tw, _), _ = cv2.getTextSize(badge_text, cv2.FONT_HERSHEY_SIMPLEX, 0.4, 1)
            cv2.rectangle(img, (x1, max(0, y1 - 18)), (min(w - 1, x1 + tw + 8), max(18, y1)), color, -1)
            cv2.putText(img, badge_text, (x1 + 4, max(14, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 0, 0), 1, cv2.LINE_AA)

        for neg in neg_items:
            x1, y1, x2, y2 = neg['box']
            color = (0, 0, 255)
            cv2.rectangle(img, (x1, y1), (x2, y2), color, 2)
            badge_text = f"{neg['label']} | {neg['confidence']}%"
            (tw, _), _ = cv2.getTextSize(badge_text, cv2.FONT_HERSHEY_SIMPLEX, 0.4, 1)
            cv2.rectangle(img, (x1, max(0, y1 - 18)), (min(w - 1, x1 + tw + 8), max(18, y1)), color, -1)
            cv2.putText(img, badge_text, (x1 + 4, max(14, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1, cv2.LINE_AA)

        for m in machinery:
            x1, y1, x2, y2 = m['box']
            color = (255, 140, 0)
            cv2.rectangle(img, (x1, y1), (x2, y2), color, 2)
            badge_text = f"{m['label']} | {m['confidence']}%"
            (tw, _), _ = cv2.getTextSize(badge_text, cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
            cv2.rectangle(img, (x1, max(0, y1 - 20)), (min(w - 1, x1 + tw + 8), max(20, y1)), color, -1)
            cv2.putText(img, badge_text, (x1 + 4, max(15, y1 - 5)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 0), 1, cv2.LINE_AA)

        for hz in hazards:
            x1, y1, x2, y2 = hz['box']
            color = (0, 0, 255)
            cv2.rectangle(img, (x1, y1), (x2, y2), color, 3)
            badge_text = f"CRITICAL HAZARD: {hz['label']} | {hz['confidence']}%"
            (tw, _), _ = cv2.getTextSize(badge_text, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
            cv2.rectangle(img, (x1, max(0, y1 - 24)), (min(w - 1, x1 + tw + 10), max(24, y1)), color, -1)
            cv2.putText(img, badge_text, (x1 + 4, max(18, y1 - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
