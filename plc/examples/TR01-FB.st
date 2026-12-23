FUNCTION_BLOCK ClampCheck
VAR_INPUT
  Confirmed : BOOL;
END_VAR
VAR_OUTPUT
  Ready : BOOL;
END_VAR
VAR
  Delay : TON;
END_VAR
Delay(IN := Confirmed, PT := T#200ms);
Ready := Delay.Q;
END_FUNCTION_BLOCK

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
  CheckClamp : ClampCheck;
  Batch : CTU;
  BatchFull AT %MX0.1 : BOOL;
  Active AT %MX0.0 : BOOL;
END_VAR
Active := Enabled AND Present;
Clamp := Active AND NOT VisionOK;
CheckClamp(Confirmed := Clamp AND Clamped);
ReadCode := CheckClamp.Ready AND NOT BarcodeOK;
Tighten := CheckClamp.Ready AND BarcodeOK AND NOT ToolOK;
Inspect := CheckClamp.Ready AND BarcodeOK AND ToolOK;
Transfer := Active AND BarcodeOK AND ToolOK AND VisionOK AND NOT Clamped AND NextReady;
Batch(CU := Transfer, R := NOT Enabled, PV := 10);
BatchFull := Batch.Q;
END_PROGRAM
