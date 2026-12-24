# 人脸模型

来自 Google MediaPipe Face Landmarker（`face_landmarker.task`，float16，v1），Apache-2.0，许可全文见 LICENSE.txt。

- `face-detector.onnx`：BlazeFace 近距离人脸检测，128×128 输入
- `face-mesh.onnx`：478 点人脸网格，256×256 输入

修改：由 TFLite 转为 ONNX（tf2onnx），权重保持半精度，输入输出改名；与原模型输出相差小于 0.001 像素。
