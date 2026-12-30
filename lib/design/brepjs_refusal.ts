// design/brepjs_refusal.ts — the alias transform's refusal
// target (v429designresolve, see run_program.ts header).
//
// A design program importing brepjs/quick (its own kernel
// init, breaking single-kernel ownership) or an
// unresolvable brepjs subpath has that specifier rewritten
// to this module with ?kind=quick|unresolvable. Loading it
// throws a marker error; run_program maps the failure to
// the named refusal (design_program_invalid /
// design_dependency_missing) with the specifier it recorded
// during the rewrite and the true remedy. Nothing imports
// this file statically.

const kind =
  /[?&]kind=([a-z]+)/.exec(import.meta.url)?.[1] ?? "unknown";

throw new Error(`camwise-design-refusal:${kind}`);
