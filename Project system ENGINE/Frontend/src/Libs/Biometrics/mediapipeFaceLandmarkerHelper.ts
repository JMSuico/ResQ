// [Layer: Frontend/Libs/Biometrics]
// Responsibility: Singleton MediaPipe FaceLandmarker loader & 3D pose / Eye Aspect Ratio (EAR) evaluator backed by /mediapipe static WASM assets.
// Falls back cleanly to null when WebGL/WASM is unavailable (e.g. headless test environments). Universal Lambdas (=>), zero 'any'.

import { FilesetResolver, FaceLandmarker, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';

export interface MediaPipeLivePoseMetrics {
  readonly detected: boolean;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly eyeOpenness: number;
  readonly earLeft: number;
  readonly earRight: number;
  readonly isBlinking: boolean;
}

const MAX_LOAD_RETRIES = 5;
const RETRY_COOLDOWN_MS = 2000;

let landmarkerPromise: Promise<FaceLandmarker | null> | null = null;
let landmarkerInstance: FaceLandmarker | null = null;
let loadAttempted = false;
let failedLoadAttempts = 0;
let lastFailureTimestampMs = 0;

export const ensureMediaPipeFaceLandmarker = async (): Promise<FaceLandmarker | null> => {
  if (landmarkerInstance) return landmarkerInstance;
  if (typeof window === 'undefined') return null;
  if (loadAttempted && landmarkerPromise) return landmarkerPromise;
  if (failedLoadAttempts >= MAX_LOAD_RETRIES) return null;
  if (lastFailureTimestampMs > 0 && Date.now() - lastFailureTimestampMs < RETRY_COOLDOWN_MS) {
    return null;
  }

  loadAttempted = true;

  landmarkerPromise = (async (): Promise<FaceLandmarker | null> => {
    try {
      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      const instance = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: '/mediapipe/face_landmarker.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.55,
        minFacePresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true
      });
      landmarkerInstance = instance;
      failedLoadAttempts = 0;
      lastFailureTimestampMs = 0;
      return instance;
    } catch {
      try {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
        const cpuInstance = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/mediapipe/face_landmarker.task',
            delegate: 'CPU'
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          minFaceDetectionConfidence: 0.55,
          minFacePresenceConfidence: 0.55,
          minTrackingConfidence: 0.55,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true
        });
        landmarkerInstance = cpuInstance;
        failedLoadAttempts = 0;
        lastFailureTimestampMs = 0;
        return cpuInstance;
      } catch {
        loadAttempted = false;
        landmarkerPromise = null;
        failedLoadAttempts += 1;
        lastFailureTimestampMs = Date.now();
        return null;
      }
    }
  })();

  return landmarkerPromise;
};

const dist2d = (ax: number, ay: number, bx: number, by: number): number =>
  Math.hypot(ax - bx, ay - by);

export const evaluateMediaPipeVideoFrame = (
  video: HTMLVideoElement,
  timestampMs: number
): MediaPipeLivePoseMetrics | null => {
  if (!landmarkerInstance || video.readyState < 2 || video.videoWidth <= 0) {
    return null;
  }

  try {
    const result: FaceLandmarkerResult = landmarkerInstance.detectForVideo(video, timestampMs);
    if (!result.faceLandmarks || result.faceLandmarks.length === 0) {
      return {
        detected: false,
        yawDeg: 0,
        pitchDeg: 0,
        eyeOpenness: 0,
        earLeft: 0,
        earRight: 0,
        isBlinking: false
      };
    }

    const lm = result.faceLandmarks[0];
    // Standard MediaPipe 468-point eye landmark indices for EAR
    // Left eye: [33, 160, 158, 133, 153, 144], Right eye: [362, 385, 387, 263, 373, 380]
    const ear = (idx: readonly [number, number, number, number, number, number]): number => {
      const p1 = lm[idx[0]];
      const p2 = lm[idx[1]];
      const p3 = lm[idx[2]];
      const p4 = lm[idx[3]];
      const p5 = lm[idx[4]];
      const p6 = lm[idx[5]];
      if (!p1 || !p2 || !p3 || !p4 || !p5 || !p6) return 0.3;
      const v1 = dist2d(p2.x, p2.y, p6.x, p6.y);
      const v2 = dist2d(p3.x, p3.y, p5.x, p5.y);
      const h = Math.max(1e-5, dist2d(p1.x, p1.y, p4.x, p4.y));
      return (v1 + v2) / (2.0 * h);
    };

    const earLeft = ear([33, 160, 158, 133, 153, 144]);
    const earRight = ear([362, 385, 387, 263, 373, 380]);
    const avgEar = (earLeft + earRight) * 0.5;

    let blinkBlend = 0;
    const blendCategories = result.faceBlendshapes?.[0]?.categories ?? [];
    for (const c of blendCategories) {
      if (c.categoryName === 'eyeBlinkLeft' || c.categoryName === 'eyeBlinkRight') {
        blinkBlend = Math.max(blinkBlend, c.score);
      }
    }

    // Approximate yaw/pitch from nose tip (1) vs eye midpoint & ears (234, 454)
    const nose = lm[1];
    const leftCheek = lm[234];
    const rightCheek = lm[454];
    const forehead = lm[10];
    const chin = lm[152];

    let yawDeg = 0;
    let pitchDeg = 0;
    if (nose && leftCheek && rightCheek) {
      const faceWidth = Math.max(1e-5, Math.abs(rightCheek.x - leftCheek.x));
      const midX = (leftCheek.x + rightCheek.x) * 0.5;
      // Negated to align with horizontally mirrored preview (turn physical right -> +yawDeg)
      yawDeg = Number((((midX - nose.x) / faceWidth) * 95.0).toFixed(1));
    }
    if (nose && forehead && chin) {
      const faceHeight = Math.max(1e-5, Math.abs(chin.y - forehead.y));
      const midY = (forehead.y + chin.y) * 0.5;
      pitchDeg = Number((((midY - nose.y) / faceHeight) * 70.0).toFixed(1));
    }

    const isBlinking = avgEar < 0.21 || blinkBlend >= 0.38;
    return {
      detected: true,
      yawDeg: Math.max(-45, Math.min(45, yawDeg)),
      pitchDeg: Math.max(-35, Math.min(35, pitchDeg)),
      eyeOpenness: Number(Math.min(1, Math.max(0, avgEar * 2.8)).toFixed(3)),
      earLeft: Number(earLeft.toFixed(3)),
      earRight: Number(earRight.toFixed(3)),
      isBlinking
    };
  } catch {
    return null;
  }
};
