# Vehicle damage model

`vehicle-damage.onnx` finds six kinds of visible damage in a photo: dent, scratch, crack, broken glass, broken light, and flat tire. It runs inside the browser through ONNX Runtime Web (see `../damage-ai.js`).

Fleetwise did not train this model. Please credit its authors:

- **Training:** [shanexf/car-damage-yolo11m-ft](https://huggingface.co/shanexf/car-damage-yolo11m-ft) (YOLO11m)
- **Browser version and testing:** [sosa123454321/cekicin-damage-yolo11m-neg-onnx](https://huggingface.co/sosa123454321/cekicin-damage-yolo11m-neg-onnx), file `model_quant.onnx`, commit `ee27c2556a5c873ce2ff959eb7e491bad60c23a8`
- **Dataset:** Wang, X., Li, W., & Wu, Z. (2023). CarDD: A new dataset for vision-based car damage detection. *IEEE Transactions on Intelligent Transportation Systems, 24*(7), 7202–7214. https://doi.org/10.1109/TITS.2023.3258480

## License

- The model is AGPL-3.0. Keep the project's source code available if you publish or host it.
- CarDD is for non-commercial research only.

## Limits

- It was trained on cars, so results on motorcycles are unreliable.
- It sees outside damage only. It cannot find engine or mechanical problems.
- Close-up photos work best. It can miss damage or mark an undamaged part, so a person must confirm every result.
