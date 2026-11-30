#!/usr/bin/env bun
// camwise — the Bun CLI entry point (V4.7).
//
// The headless CLI over the camwise library: the same 17
// commands, flags, JSON envelope, and exit codes as the
// Python CLI (mldxf.py), reimplemented on the TypeScript
// library. Run with `bun camwise.ts <command> ...` (or
// camwise.bat on Windows).
//
// Exit codes: 0 success; 1 a named CamwiseError; 2
// internal_error. --json prints exactly one JSON object on
// stdout.

import { main } from "./lib/app/cli.ts";

process.exitCode = await main(process.argv.slice(2));
