const video = document.querySelector("#camera");
const canvas = document.querySelector("#effects");
const context = canvas.getContext("2d");
const stage = document.querySelector(".stage");
const emptyState = document.querySelector("#stage-empty");
const cameraError = document.querySelector("#camera-error");
const startButtons = [document.querySelector("#start-button"), document.querySelector("#panel-start-button")];
const stopButton = document.querySelector("#stop-button");
const statusPill = document.querySelector("#status-pill");
const statusText = document.querySelector("#status-text");
const trackingText = document.querySelector("#tracking-text");
const trackingDot = document.querySelector("#tracking-dot");
const gestureState = document.querySelector("#gesture-state");
const resolution = document.querySelector("#resolution");
const fpsValue = document.querySelector("#fps-value");
const flash = document.querySelector("#gesture-flash");

const connections = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15],
  [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
let handLandmarker;
let cameraStream;
let animationFrame = 0;
let previousVideoTime = -1;
let lastShotAt = 0;
let wasShooterGesture = false;
let previousFrameAt = 0;
let fpsFrames = 0;
let fpsStartedAt = 0;
let smoothedLandmarks = null;
let projectiles = [];
let lastDetectionAt = 0;
let renderedVideoWidth = 0;
let renderedVideoHeight = 0;
let videoOffsetX = 0;
let videoOffsetY = 0;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function resizeCanvas() {
  const bounds = stage.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(bounds.width * ratio);
  canvas.height = Math.round(bounds.height * ratio);
  canvas.style.width = `${bounds.width}px`;
  canvas.style.height = `${bounds.height}px`;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function setStatus(status) {
  statusPill.classList.toggle("is-ready", status === "READY");
  statusText.textContent = status;
}

function setError(message) {
  cameraError.textContent = message;
  cameraError.hidden = !message;
}

async function loadHandTracker() {
  if (handLandmarker) return handLandmarker;
  setStatus("LOADING");
  const { FilesetResolver, HandLandmarker } = await import(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22"
  );
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm",
  );
  const options = {
    baseOptions: {
      modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  try {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "GPU" },
    });
  } catch {
    handLandmarker = await HandLandmarker.createFromOptions(vision, options);
  }
  return handLandmarker;
}

async function startCamera() {
  if (cameraStream) return;
  setError("");
  startButtons.forEach((button) => {
    button.disabled = true;
    button.querySelector("span").textContent = "STARTING…";
  });
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera access requires a secure connection. Open this site on HTTPS or localhost.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "user",
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 30 },
      },
    });
    cameraStream = stream;
    video.srcObject = stream;
    await video.play();
    await loadHandTracker();
    resizeCanvas();
    emptyState.hidden = true;
    stage.classList.add("is-live");
    stopButton.hidden = false;
    resolution.textContent = `${video.videoWidth} × ${video.videoHeight}`;
    setStatus("READY");
    animationFrame = requestAnimationFrame(trackFrame);
  } catch (error) {
    cameraStream?.getTracks().forEach((track) => track.stop());
    cameraStream = null;
    video.srcObject = null;
    setStatus("OFFLINE");
    const message = error?.name === "NotAllowedError"
      ? "Camera permission was blocked. Allow camera access in your browser settings, then try again."
      : error?.name === "NotFoundError"
        ? "No camera was found. Connect a camera and try again."
        : error?.name === "NotReadableError"
          ? "Your camera is already in use by another app. Close it and try again."
          : error instanceof TypeError
            ? "Could not load the hand-tracking engine. Check your internet connection and try again."
            : error?.message || "Could not start the camera. Please try again.";
    setError(message);
  } finally {
    startButtons.forEach((button) => {
      button.disabled = false;
      button.querySelector("span").textContent = button.id === "start-button" ? "ENABLE CAMERA" : "LET’S PLAY";
    });
  }
}

function stopCamera() {
  cancelAnimationFrame(animationFrame);
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  video.srcObject = null;
  handLandmarker?.close();
  handLandmarker = null;
  previousVideoTime = -1;
  smoothedLandmarks = null;
  projectiles = [];
  wasShooterGesture = false;
  context.clearRect(0, 0, canvas.width, canvas.height);
  emptyState.hidden = false;
  stage.classList.remove("is-live");
  stopButton.hidden = true;
  resolution.textContent = "CAMERA OFF";
  trackingText.textContent = "Not active";
  trackingDot.classList.remove("is-tracking");
  gestureState.textContent = "WAITING FOR HAND";
  fpsValue.textContent = "—";
  setStatus("OFFLINE");
}

function smoothLandmarks(landmarks) {
  const now = performance.now();
  const elapsed = lastDetectionAt ? now - lastDetectionAt : 33;
  const alpha = clamp(1 - Math.exp(-elapsed / 48), 0.16, 0.8);
  lastDetectionAt = now;
  if (!smoothedLandmarks || smoothedLandmarks.length !== landmarks.length) {
    smoothedLandmarks = landmarks.map(({ x, y, z }) => ({ x, y, z }));
    return smoothedLandmarks;
  }
  smoothedLandmarks = landmarks.map((point, index) => {
    const previous = smoothedLandmarks[index];
    return {
      x: previous.x + (point.x - previous.x) * alpha,
      y: previous.y + (point.y - previous.y) * alpha,
      z: previous.z + (point.z - previous.z) * alpha,
    };
  });
  return smoothedLandmarks;
}

function fingerExtended(landmarks, tip, pip, mcp, wrist = 0) {
  const tipDistance = Math.hypot(landmarks[tip].x - landmarks[wrist].x, landmarks[tip].y - landmarks[wrist].y);
  const pipDistance = Math.hypot(landmarks[pip].x - landmarks[wrist].x, landmarks[pip].y - landmarks[wrist].y);
  const mcpDistance = Math.hypot(landmarks[mcp].x - landmarks[wrist].x, landmarks[mcp].y - landmarks[wrist].y);
  return tipDistance > pipDistance * 1.08 && tipDistance > mcpDistance * 1.22;
}

function detectShooterGesture(landmarks) {
  const indexUp = fingerExtended(landmarks, 8, 6, 5);
  const middleUp = fingerExtended(landmarks, 12, 10, 9);
  const ringUp = fingerExtended(landmarks, 16, 14, 13);
  const pinkyUp = fingerExtended(landmarks, 20, 18, 17);
  return indexUp && pinkyUp && !middleUp && !ringUp;
}

function landmarkPoint(landmark) {
  return {
    x: stage.clientWidth - (landmark.x * renderedVideoWidth - videoOffsetX),
    y: landmark.y * renderedVideoHeight - videoOffsetY,
  };
}

function fireWeb(landmarks, now) {
  const tip = landmarkPoint(landmarks[8]);
  const base = landmarkPoint(landmarks[5]);
  let dx = tip.x - base.x;
  let dy = tip.y - base.y;
  const length = Math.hypot(dx, dy) || 1;
  dx /= length;
  dy /= length;
  projectiles.push({
    x: tip.x,
    y: tip.y,
    vx: dx * 880,
    vy: dy * 880,
    age: 0,
    length: 0,
    bornAt: now,
  });
  flash.classList.remove("fire");
  void flash.offsetWidth;
  flash.classList.add("fire");
  lastShotAt = now;
}

function drawHand(landmarks) {
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  for (const [from, to] of connections) {
    const start = landmarkPoint(landmarks[from]);
    const end = landmarkPoint(landmarks[to]);
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
  }
  context.strokeStyle = "rgba(204, 255, 94, 0.68)";
  context.lineWidth = 2;
  context.shadowColor = "rgba(204, 255, 94, 0.65)";
  context.shadowBlur = 8;
  context.stroke();
  context.shadowBlur = 0;

  for (const index of [4, 8, 12, 16, 20]) {
    const point = landmarkPoint(landmarks[index]);
    context.beginPath();
    context.arc(point.x, point.y, index === 8 ? 4.5 : 3, 0, Math.PI * 2);
    context.fillStyle = index === 8 ? "#f5f5f7" : "#ccff5e";
    context.fill();
  }
}

function drawProjectiles(delta, width, height, now) {
  projectiles = projectiles.filter((web) => web.age < 1.25);
  context.lineCap = "round";
  for (const web of projectiles) {
    const elapsed = Math.min(delta, 0.05);
    web.x += web.vx * elapsed;
    web.y += web.vy * elapsed;
    web.age = (now - web.bornAt) / 1000;
    web.length = Math.min(web.length + 1100 * elapsed, 64);
    const tailX = web.x - (web.vx / 880) * web.length;
    const tailY = web.y - (web.vy / 880) * web.length;
    context.beginPath();
    context.moveTo(tailX, tailY);
    context.lineTo(web.x, web.y);
    context.strokeStyle = `rgba(230, 250, 255, ${Math.max(0, 1 - web.age / 1.25)})`;
    context.lineWidth = 2.5;
    context.shadowColor = "#8de9ff";
    context.shadowBlur = 13;
    context.stroke();
    context.shadowBlur = 0;
    context.beginPath();
    context.arc(web.x, web.y, 3, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.fill();
  }
  projectiles = projectiles.filter((web) => web.x > -width * 0.1 && web.x < width * 1.1 && web.y > -height * 0.1 && web.y < height * 1.1);
}

function updateFps(now) {
  if (!fpsStartedAt) fpsStartedAt = now;
  fpsFrames += 1;
  if (now - fpsStartedAt >= 1000) {
    fpsValue.textContent = String(Math.round((fpsFrames * 1000) / (now - fpsStartedAt)));
    fpsFrames = 0;
    fpsStartedAt = now;
  }
}

function trackFrame(now) {
  if (!cameraStream || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    animationFrame = requestAnimationFrame(trackFrame);
    return;
  }
  const bounds = stage.getBoundingClientRect();
  const delta = previousFrameAt ? (now - previousFrameAt) / 1000 : 1 / 30;
  previousFrameAt = now;
  if (canvas.width !== Math.round(bounds.width * Math.min(window.devicePixelRatio || 1, 2))
    || canvas.height !== Math.round(bounds.height * Math.min(window.devicePixelRatio || 1, 2))) {
    resizeCanvas();
  }
  const ratio = canvas.width / bounds.width;
  const width = bounds.width;
  const height = bounds.height;
  const coverScale = Math.max(width / video.videoWidth, height / video.videoHeight);
  renderedVideoWidth = video.videoWidth * coverScale;
  renderedVideoHeight = video.videoHeight * coverScale;
  videoOffsetX = (renderedVideoWidth - width) / 2;
  videoOffsetY = (renderedVideoHeight - height) / 2;
  context.clearRect(0, 0, width, height);

  if (video.currentTime !== previousVideoTime) {
    previousVideoTime = video.currentTime;
    const result = handLandmarker.detectForVideo(video, now);
    if (result.landmarks.length) {
      const landmarks = smoothLandmarks(result.landmarks[0]);
      const shooterGesture = detectShooterGesture(landmarks);
      trackingText.textContent = shooterGesture ? "Shooter ready!" : "Hand in frame";
      trackingDot.classList.add("is-tracking");
      gestureState.textContent = shooterGesture ? "WEB-SHOOTER READY" : "HAND TRACKED";
      if (shooterGesture && (!wasShooterGesture || now - lastShotAt > 580)) {
        fireWeb(landmarks, now);
      }
      wasShooterGesture = shooterGesture;
      drawHand(landmarks);
    } else {
      trackingText.textContent = "Not in frame";
      trackingDot.classList.remove("is-tracking");
      gestureState.textContent = "LOOKING FOR HAND";
      wasShooterGesture = false;
      smoothedLandmarks = null;
    }
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawProjectiles(delta, width, height, now);
  updateFps(now);
  animationFrame = requestAnimationFrame(trackFrame);
}

startButtons.forEach((button) => button.addEventListener("click", startCamera));
stopButton.addEventListener("click", stopCamera);
window.addEventListener("resize", resizeCanvas, { passive: true });
document.addEventListener("visibilitychange", () => {
  if (document.hidden && cameraStream) {
    cancelAnimationFrame(animationFrame);
  } else if (!document.hidden && cameraStream) {
    animationFrame = requestAnimationFrame(trackFrame);
  }
});
