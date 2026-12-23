PROGRAM TR01
VAR
  Present AT %IX0.0 : BOOL;
  Clamped AT %IX0.1 : BOOL;
  BarcodeOK AT %IX0.2 : BOOL;
  ToolOK AT %IX0.3 : BOOL;
  VisionOK AT %IX0.4 : BOOL;
  NextReady AT %IX0.5 : BOOL;
  Enabled AT %IX0.6 : BOOL;
  Clamp AT %QX0.0 : BOOL;
  ReadCode AT %QX0.1 : BOOL;
  Tighten AT %QX0.2 : BOOL;
  Inspect AT %QX0.3 : BOOL;
  Transfer AT %QX0.4 : BOOL;
  Active AT %MX0.0 : BOOL;
END_VAR
Active := Enabled AND Present;
Clamp := Active AND NOT VisionOK;
ReadCode := Clamp AND Clamped AND NOT BarcodeOK;
Tighten := Clamp AND Clamped AND BarcodeOK AND NOT ToolOK;
Inspect := Clamp AND Clamped AND BarcodeOK AND ToolOK;
Transfer := Active AND BarcodeOK AND ToolOK AND VisionOK AND NOT Clamped AND NextReady;
END_PROGRAM
