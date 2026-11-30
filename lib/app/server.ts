// app/server.ts — the server route table (V4_SCOPE.md §3.3).
//
// The server is the website's backend over the same library:
// it serves the static site, exposes the job API, and runs
// stages on demand. The route table below is server/server.ts's
// — the V4 server is a port, not a redesign, so the website's
// fetch calls keep working.
//
// Errors render as the HTTP error body from model/errors.ts:
// internal_error → 500, not_found → 404, every other named
// error → 400. A route that is not in this table is 404
// (not_found), never a silent 200.
//
// This file is the route table only — the handlers land in
// V4.7 (config / job-model / CLI port) with the server port.
// The table is written so the port can fill it in without
// changing a caller: a route is a method, a path pattern, and
// a handler.

import { CamwiseError } from "../model/index.ts";

/** A path pattern: literal segments, plus ":id" for the job
 * id and "*" for the download tail. */
export type RoutePattern = string;

/** A server route: its method, its path pattern, what it does,
 * and its handler. The handler receives the request as a
 * plain object (the port decides the framework) and returns a
 * Response. */
export interface ServerRoute {
  method: "GET" | "POST" | "PUT";
  pattern: RoutePattern;
  description: string;
  handler: (req: Request) => Promise<Response>;
}

/** A handler that is not ported yet — it fails with
 * internal_error, never with a fake success. */
export function unportedRoute(pattern: string): ServerRoute["handler"] {
  return async () => {
    throw new CamwiseError("internal_error", `server route ${pattern} lands in V4.7 (config / job-model / CLI port)`);
  };
}

/** The route table, in server/server.ts's order. */
export const SERVER_ROUTES: ServerRoute[] = [
  { method: "GET", pattern: "/", description: "Serve index.html.", handler: unportedRoute("GET /") },
  { method: "GET", pattern: "/public/*", description: "Serve a static asset.", handler: unportedRoute("GET /public/*") },
  { method: "GET", pattern: "/api/health", description: "Liveness: { ok: true }.", handler: unportedRoute("GET /api/health") },
  { method: "POST", pattern: "/api/jobs", description: "Create a job from a STEP (runs the pipeline).", handler: unportedRoute("POST /api/jobs") },
  { method: "GET", pattern: "/api/jobs", description: "List jobs.", handler: unportedRoute("GET /api/jobs") },
  { method: "GET", pattern: "/api/jobs/:id", description: "Read one job.", handler: unportedRoute("GET /api/jobs/:id") },
  { method: "POST", pattern: "/api/jobs/:id/rerun", description: "Re-run a job's stages.", handler: unportedRoute("POST /api/jobs/:id/rerun") },
  { method: "POST", pattern: "/api/jobs/:id/guides", description: "Re-place clamps and re-prove the balance.", handler: unportedRoute("POST /api/jobs/:id/guides") },
  { method: "POST", pattern: "/api/jobs/:id/toolpaths", description: "Regenerate toolpaths.", handler: unportedRoute("POST /api/jobs/:id/toolpaths") },
  { method: "POST", pattern: "/api/jobs/:id/gcode", description: "Post (and verify) G-code.", handler: unportedRoute("POST /api/jobs/:id/gcode") },
  { method: "GET", pattern: "/api/jobs/:id/validate", description: "Validate a job.", handler: unportedRoute("GET /api/jobs/:id/validate") },
  { method: "GET", pattern: "/api/jobs/:id/geometry", description: "Dump a job's layer geometry.", handler: unportedRoute("GET /api/jobs/:id/geometry") },
  { method: "POST", pattern: "/api/jobs/:id/cancel", description: "Cancel a running job.", handler: unportedRoute("POST /api/jobs/:id/cancel") },
  { method: "GET", pattern: "/api/jobs/:id/status", description: "A job's run status.", handler: unportedRoute("GET /api/jobs/:id/status") },
  { method: "GET", pattern: "/api/jobs/:id/events", description: "A job's event stream (SSE).", handler: unportedRoute("GET /api/jobs/:id/events") },
  { method: "GET", pattern: "/api/jobs/:id/download/*", description: "Download a job output file.", handler: unportedRoute("GET /api/jobs/:id/download/*") },
  { method: "GET", pattern: "/api/:library", description: "Read a home library (machine / tools / clamps / preferences).", handler: unportedRoute("GET /api/:library") },
  { method: "PUT", pattern: "/api/:library", description: "Write a home library.", handler: unportedRoute("PUT /api/:library") },
];

/** Look a route up by method + pattern. */
export function findRoute(method: string, pattern: string): ServerRoute | undefined {
  return SERVER_ROUTES.find((r) => r.method === method && r.pattern === pattern);
}
