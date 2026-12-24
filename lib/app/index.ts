// app/ — the public entry point for the layer.
//
// The CLI and the server are the two heads over the same
// library. Both are thin: they parse input, call a stage, and
// render the result. No stage logic lives here.

export * from "./cli.ts";
export * from "./server.ts";
export * from "./subprocess.ts";
export * from "./assemble.ts";
export * from "./format.ts";
export * from "./plan.ts";
export * from "./commands.ts";
export * from "./view_build.ts";
export * from "./mcp.ts";
export * from "./activity_log.ts";
export * from "./setup_sheet.ts";
export * from "./inlay_plug_job.ts";
