// design/ — the public entry point for the layer.
//
// Everything above design/ reaches the design-program
// verify loop through here — never by importing brepjs
// directly, and never by importing a deep file (the import
// lint enforces both). Programs live in design/programs/
// as .brep.ts files; they import brepjs, nothing in lib/.

export * from "./run_program.ts";
