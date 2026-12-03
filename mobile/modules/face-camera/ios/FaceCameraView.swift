import ExpoModulesCore
import UIKit
import AVFoundation
import Vision
import ImageIO

public class FaceCameraView: ExpoView, AVCaptureVideoDataOutputSampleBufferDelegate, AVCapturePhotoCaptureDelegate {
  private let session = AVCaptureSession()
  private var previewLayer: AVCaptureVideoPreviewLayer?
  private let photoOutput = AVCapturePhotoOutput()
  private let videoDataOutput = AVCaptureVideoDataOutput()
  private let sessionQueue = DispatchQueue(label: "com.lcu.facecamera.sessionQueue")
  private let analysisQueue = DispatchQueue(label: "com.lcu.facecamera.analysisQueue")

  private var pendingCapturePromise: Promise?
  private var isConfigured = false
  private let stateLock = NSLock()
  private var _isActive: Bool = true
  private var _facing: String = "front"

  let onFaceStatusChanged = EventDispatcher()

  var isActive: Bool {
    get { stateLock.lock(); defer { stateLock.unlock() }; return _isActive }
    set {
      stateLock.lock()
      let changed = _isActive != newValue
      _isActive = newValue
      stateLock.unlock()
      guard changed else { return }
      sessionQueue.async { [weak self] in
        guard let self = self, self.isConfigured else { return }
        if newValue {
          if !self.session.isRunning { self.session.startRunning() }
        } else {
          if self.session.isRunning { self.session.stopRunning() }
        }
      }
    }
  }

  var facing: String {
    get { stateLock.lock(); defer { stateLock.unlock() }; return _facing }
    set {
      stateLock.lock()
      let changed = _facing != newValue
      _facing = newValue
      stateLock.unlock()
      guard changed else { return }
      reconfigureCameraInput()
    }
  }

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    setupCamera()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer?.frame = bounds
  }

  public override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil {
      sessionQueue.async { [weak self] in
        self?.session.stopRunning()
      }
    } else {
      sessionQueue.async { [weak self] in
        guard let self = self else { return }
        if self.isActive && !self.session.isRunning {
          self.session.startRunning()
        }
      }
    }
  }

  private func cameraPosition() -> AVCaptureDevice.Position {
    return facing == "back" ? .back : .front
  }

  private func reconfigureCameraInput() {
    sessionQueue.async { [weak self] in
      guard let self = self, self.isConfigured else { return }
      self.session.beginConfiguration()
      for input in self.session.inputs {
        self.session.removeInput(input)
      }
      if let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: self.cameraPosition()),
         let input = try? AVCaptureDeviceInput(device: device),
         self.session.canAddInput(input) {
        self.session.addInput(input)
      }
      self.session.commitConfiguration()
    }
  }

  private func setupCamera() {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      self.session.beginConfiguration()
      self.session.sessionPreset = .high

      guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: self.cameraPosition()),
            let input = try? AVCaptureDeviceInput(device: camera) else {
        self.session.commitConfiguration()
        return
      }

      if self.session.canAddInput(input) {
        self.session.addInput(input)
      }

      if self.session.canAddOutput(self.photoOutput) {
        self.session.addOutput(self.photoOutput)
      }

      self.videoDataOutput.alwaysDiscardsLateVideoFrames = true
      self.videoDataOutput.setSampleBufferDelegate(self, queue: self.analysisQueue)
      if self.session.canAddOutput(self.videoDataOutput) {
        self.session.addOutput(self.videoDataOutput)
      }

      self.session.commitConfiguration()
      self.isConfigured = true

      DispatchQueue.main.async {
        let preview = AVCaptureVideoPreviewLayer(session: self.session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = self.bounds
        self.layer.addSublayer(preview)
        self.previewLayer = preview
      }

      if self.isActive {
        self.session.startRunning()
      }
    }
  }

  // MARK: - AVCaptureVideoDataOutputSampleBufferDelegate (Live In-Memory Analysis)

  public func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
    guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let frameWidth = CVPixelBufferGetWidth(pixelBuffer)
    let frameHeight = CVPixelBufferGetHeight(pixelBuffer)

    let request = VNDetectFaceLandmarksRequest { [weak self] (req, error) in
      guard let self = self else { return }
      if let error = error {
        return
      }
      guard let results = req.results as? [VNFaceObservation] else {
        self.emitNoFace()
        return
      }
      self.analyzeFaceObservations(results, frameWidth: frameWidth, frameHeight: frameHeight)
    }

    let orientation: CGImagePropertyOrientation = facing == "back" ? .right : .leftMirrored
    let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: orientation, options: [:])
    try? handler.perform([request])
  }

  private func emitNoFace() {
    DispatchQueue.main.async { [weak self] in
      self?.onFaceStatusChanged([
        "status": "NO_FACE",
        "reason": "Position your face inside the oval guide",
        "faceCount": 0,
        "angles": ["pitch": 0, "yaw": 0, "roll": 0],
        "areaRatio": 0.0
      ])
    }
  }

  private func analyzeFaceObservations(_ faces: [VNFaceObservation], frameWidth: Int, frameHeight: Int) {
    if faces.isEmpty {
      emitNoFace()
      return
    }

    if faces.count > 1 {
      DispatchQueue.main.async { [weak self] in
        self?.onFaceStatusChanged([
          "status": "MULTIPLE_FACES",
          "reason": "Multiple faces detected. Ensure only one person is in frame.",
          "faceCount": faces.count,
          "angles": ["pitch": 0, "yaw": 0, "roll": 0],
          "areaRatio": 0.0
        ])
      }
      return
    }

    let face = faces[0]

    // Euler Angles (convert radians to degrees)
    let rollRad = face.roll?.doubleValue ?? 0.0
    let yawRad = face.yaw?.doubleValue ?? 0.0
    let pitchRad = face.pitch?.doubleValue ?? 0.0

    let roll = Int(round(rollRad * 180.0 / .pi))
    let yaw = Int(round(yawRad * 180.0 / .pi))
    let pitch = Int(round(pitchRad * 180.0 / .pi))

    // Bounding Box (Apple Vision coordinates have bottom-left origin; convert to top-left)
    let bbox = face.boundingBox
    let x = Double(bbox.origin.x)
    let y = Double(1.0 - bbox.origin.y - bbox.size.height)
    let width = Double(bbox.size.width)
    let height = Double(bbox.size.height)
    let areaRatio = width * height

    // Eye Openness Estimation using landmark geometry (Eye Aspect Ratio)
    var leftEyeOpen = 0.9
    var rightEyeOpen = 0.9

    if let leftLandmarks = face.landmarks?.leftEye, leftLandmarks.pointCount >= 6 {
      let pts = leftLandmarks.normalizedPoints
      let eyeHeight = abs(pts[1].y - pts[5].y) + abs(pts[2].y - pts[4].y)
      let eyeWidth = abs(pts[0].x - pts[3].x) * 2.0
      let ear = eyeWidth > 0 ? eyeHeight / eyeWidth : 0.25
      leftEyeOpen = ear >= 0.20 ? 0.85 : 0.15
    }

    if let rightLandmarks = face.landmarks?.rightEye, rightLandmarks.pointCount >= 6 {
      let pts = rightLandmarks.normalizedPoints
      let eyeHeight = abs(pts[1].y - pts[5].y) + abs(pts[2].y - pts[4].y)
      let eyeWidth = abs(pts[0].x - pts[3].x) * 2.0
      let ear = eyeWidth > 0 ? eyeHeight / eyeWidth : 0.25
      rightEyeOpen = ear >= 0.20 ? 0.85 : 0.15
    }

    // Validation Rules
    var status = "ALIGNED"
    var reason = "Face properly aligned"

    if abs(roll) > 10 {
      status = "INVALID_ANGLES"
      reason = "Keep head level and upright"
    } else if abs(yaw) > 15 {
      status = "INVALID_ANGLES"
      reason = yaw > 0 ? "Turn slightly to your right" : "Turn slightly to your left"
    } else if abs(pitch) > 15 {
      status = "INVALID_ANGLES"
      reason = pitch > 0 ? "Tilt head slightly down" : "Tilt head slightly up"
    } else if areaRatio < 0.12 {
      status = "TOO_FAR"
      reason = "Move closer to the camera"
    } else if areaRatio > 0.85 {
      status = "TOO_CLOSE"
      reason = "Move slightly back from camera"
    }

    // 5-Point Landmark Extraction (Apple Vision -> Image Pixel Coordinate System)
    var landmarksMap: [String: [String: Double]]? = nil
    if let landmarks = face.landmarks {
      // In Apple Vision, boundingBox origin is bottom-left [0..1] and landmark points
      // are relative to the bounding box [0..1].
      // Map to top-left image pixel coordinates to match ML Kit Android:
      // x_pixel = (bbox.origin.x + pt.x * bbox.size.width) * frameWidth
      // y_pixel = (1.0 - (bbox.origin.y + pt.y * bbox.size.height)) * frameHeight
      let fW = Double(frameWidth)
      let fH = Double(frameHeight)
      func mapVisionPoint(_ pt: CGPoint) -> [String: Double] {
        let px = Double(bbox.origin.x + pt.x * bbox.size.width) * fW
        let py = Double(1.0 - (bbox.origin.y + pt.y * bbox.size.height)) * fH
        return ["x": px, "y": py]
      }

      if let leftEye = landmarks.leftEye,
         let rightEye = landmarks.rightEye,
         let nose = landmarks.nose,
         let lips = landmarks.outerLips,
         leftEye.pointCount > 0,
         rightEye.pointCount > 0,
         nose.pointCount > 0,
         lips.pointCount >= 4 {

        let avgLeftEye = CGPoint(
          x: leftEye.normalizedPoints.map { $0.x }.reduce(0, +) / CGFloat(leftEye.pointCount),
          y: leftEye.normalizedPoints.map { $0.y }.reduce(0, +) / CGFloat(leftEye.pointCount)
        )
        let avgRightEye = CGPoint(
          x: rightEye.normalizedPoints.map { $0.x }.reduce(0, +) / CGFloat(rightEye.pointCount),
          y: rightEye.normalizedPoints.map { $0.y }.reduce(0, +) / CGFloat(rightEye.pointCount)
        )
        // Nose base is the lowest vertical point in bottom-left coordinates (min y)
        let noseBase = nose.normalizedPoints.min(by: { $0.y < $1.y }) ?? nose.normalizedPoints[0]

        // Outer mouth corners: left mouth corner (min x) and right mouth corner (max x)
        let mouthLeft = lips.normalizedPoints.min(by: { $0.x < $1.x }) ?? lips.normalizedPoints[0]
        let mouthRight = lips.normalizedPoints.max(by: { $0.x < $1.x }) ?? lips.normalizedPoints[lips.pointCount - 1]

        landmarksMap = [
          "leftEye": mapVisionPoint(avgLeftEye),
          "rightEye": mapVisionPoint(avgRightEye),
          "noseBase": mapVisionPoint(noseBase),
          "mouthLeft": mapVisionPoint(mouthLeft),
          "mouthRight": mapVisionPoint(mouthRight)
        ]
      }
    }

    DispatchQueue.main.async { [weak self] in
      var payload: [String: Any] = [
        "status": status,
        "reason": reason,
        "faceCount": 1,
        "angles": ["pitch": pitch, "yaw": yaw, "roll": roll],
        "eyesOpen": ["left": leftEyeOpen, "right": rightEyeOpen],
        "areaRatio": areaRatio,
        "boundingBox": ["x": x, "y": y, "width": width, "height": height]
      ]
      if let landmarksMap = landmarksMap {
        payload["landmarks"] = landmarksMap
      }
      self?.onFaceStatusChanged(payload)
    }
  }

  // MARK: - Single Photo Capture

  func takePicture(promise: Promise) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      self.pendingCapturePromise = promise
      let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
      self.photoOutput.capturePhoto(with: settings, delegate: self)
    }
  }

  public func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
    guard let promise = pendingCapturePromise else { return }
    pendingCapturePromise = nil

    if let error = error {
      promise.reject("CAPTURE_ERROR", error.localizedDescription)
      return
    }

    guard let photoData = photo.fileDataRepresentation() else {
      promise.reject("CAPTURE_ERROR", "Failed to retrieve photo data")
      return
    }

    let fileName = "live_face_\(Int(Date().timeIntervalSince1970 * 1000)).jpg"
    let filePath = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(fileName)

    do {
      try photoData.write(to: filePath)
      let uri = filePath.absoluteString
      var pixelWidth = 0
      var pixelHeight = 0
      if let src = CGImageSourceCreateWithData(photoData as CFData, nil),
         let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any] {
        let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        let orient = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        let swapped = orient >= 5 && orient <= 8
        pixelWidth = swapped ? h : w
        pixelHeight = swapped ? w : h
      }
      let result: [String: Any] = [
        "uri": uri,
        "width": pixelWidth,
        "height": pixelHeight
      ]
      promise.resolve(result)
    } catch {
      promise.reject("CAPTURE_ERROR", "Failed to write photo to disk: \(error.localizedDescription)")
    }
  }
}
