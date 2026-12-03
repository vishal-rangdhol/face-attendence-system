import ExpoModulesCore

public class FaceCameraModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FaceCamera")

    View(FaceCameraView.self) {
      Events("onFaceStatusChanged")

      Prop("isActive") { (view: FaceCameraView, active: Bool?) in
        view.isActive = active ?? true
      }

      Prop("facing") { (view: FaceCameraView, facing: String?) in
        view.facing = facing ?? "front"
      }

      AsyncFunction("takePicture") { (view: FaceCameraView, promise: Promise) in
        view.takePicture(promise: promise)
      }
    }
  }
}
