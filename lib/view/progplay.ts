// view/progplay.ts — V4.22 follow-up: the progressive-playback driver
// for the 3D view.
//
// Pure state machine, no DOM: the view (lib/view/entry.ts) owns the
// clock (requestAnimationFrame), the buttons, and the mesh; the driver
// owns the ProgressivePlayback session and the rule that the playhead
// never passes the computed frontier. The driver wraps the view's OWN
// playback instance (createPlayback) — one playhead, shared by the
// tool marker, the timeline, and the stock — so the view passes its
// playback in rather than the driver building a second one.
//
// Two clocks, one playhead: tick(dt) advances the tool marker cheaply
// (playback.tick — a move-index jump, no grid work) and clamps the
// index at the frontier; the stock grid follows through syncStock(),
// which the view calls throttled (one grid seek per 250 ms during
// playback — a slice re-simulation is ~0.3 s worst case, so seeking
// the grid on every animation frame would jank playback). Scrub /
// jump seek the grid immediately: they are user-initiated, not
// per-frame.
//
// The session is CPU or GPU: createProgplayDriver wraps the CPU
// session (stepPlayback, synchronous), createGpuProgplayDriver
// wraps the GPU session (stepPlaybackGpu, async — a slice is GPU
// dispatches + readbacks). The playhead rules are identical for
// both — the shared core below is parameterized by the session
// ops (status / step / seek); only the step's synchrony differs.
// The GPU path's seek grid is the session grid, promoted to the
// live tiers as bails land (see sim_playback_gpu.ts); seeks
// re-simulate on the CPU while building, never on the device.
import {
  createGpuProgressivePlayback,
  createProgressivePlayback,
  playbackStatus,
  playbackStatusGpu,
  seekPlayback,
  seekPlaybackGpu,
  stepPlayback,
  stepPlaybackGpu,
  type GpuProgressivePlayback,
  type PlaybackSeekReport,
  type PlaybackStatus,
  type PreparedSim,
  type ProgressivePlayback,
  type SeekState,
} from "../execution/index.ts";
import type { createPlayback } from "../execution/index.ts";

/** The playback status plus the view's play state. */
export type ProgplayStatus = PlaybackStatus & {
  playing: boolean;
  speed: number;
  /** Playing but parked at the frontier, waiting for the sim. */
  waitingAtFrontier: boolean;
  /** The user has moved the playhead (play / seek / jump). */
  userMoved: boolean;
  /** Chunk tier upgrades resolved so far (GPU sessions only). */
  bailsResolved?: number;
};

/** The GPU driver's shape: the same driver, over the GPU
 * session, with an async stepCompute. */
export type GpuProgplayDriver = ProgplayDriver<GpuProgressivePlayback, Promise<boolean>>;

/** One tick's advance: the playhead after clamping, the frontier,
 * and whether play ran out of computed sim. */
export type ProgplayTickReport = {
  playheadMove: number;
  frontierMove: number;
  hitFrontier: boolean;
  waitingAtFrontier: boolean;
};

export type ProgplayDriver<S = ProgressivePlayback, Step = boolean> = {
  prep: PreparedSim;
  session: S;
  playback: ReturnType<typeof createPlayback>;
  /** Compute the next slice; true when the sim is finished. The
   * GPU driver's step is async (GPU dispatches + readbacks), so
   * its stepCompute returns a promise of the same boolean. */
  stepCompute: () => Step;
  play: () => void;
  pause: () => void;
  setSpeed: (speed: number) => void;
  /** Advance the playhead by dt wall seconds at the current speed,
   * clamped at the frontier. The grid is NOT sought here — call
   * syncStock (throttled) for that. */
  tick: (dtSeconds: number) => ProgplayTickReport;
  /** Seek the playhead AND the grid (scrub / jump: immediate).
   * Held at the frontier when past it. */
  seek: (move: number) => PlaybackSeekReport;
  /** Jump to an operation's first move (held at the frontier when
   * past it). */
  jumpToOperation: (opIndex: number) => PlaybackSeekReport;
  /** Bring the grid to the current playhead (the throttled
   * stock-follow during playback). */
  syncStock: () => PlaybackSeekReport;
  /** At completion, show the final stock when the user never moved
   * the playhead and is not playing; null otherwise (or before
   * completion). */
  seekToEndIfUnplayed: () => PlaybackSeekReport | null;
  status: () => ProgplayStatus;
};

/** The session surface the driver needs: the playhead state +
 * total (both sessions carry them), plus the ops that differ
 * between the CPU and GPU sessions (status / step / seek). */
type DriverSession = {
  state: SeekState;
  totalMoves: number;
};

type DriverOps<Step> = {
  status: () => PlaybackStatus & { bailsResolved?: number };
  step: () => Step;
  seek: (move: number) => PlaybackSeekReport;
};

/** The shared driver core: the playhead rules are identical for
 * both sessions — only the session behind them differs (the GPU
 * session's step is async). `session` is the session the driver
 * wraps; `ops` is its status / step / seek. */
function buildDriver<S extends DriverSession, Step>(
  prep: PreparedSim,
  playback: ReturnType<typeof createPlayback>,
  session: S,
  ops: DriverOps<Step>,
): ProgplayDriver<S, Step> {
  let userMoved = false;

  function status(): ProgplayStatus {
    const st = ops.status();
    // The playhead is the TOOL position (playback.state.index) — the
    // timeline, the scrubber, and the tick advance it. The session
    // grid (st.playheadMove) trails it by up to one throttled
    // syncStock during playback; the grid position is visible
    // separately as the stock move (sceneInfo stockMove).
    return {
      ...st,
      playheadMove: playback.state.index,
      playing: playback.state.playing,
      speed: playback.state.speed,
      waitingAtFrontier:
        playback.state.playing && !st.complete && playback.state.index >= st.frontierMove,
      userMoved,
    };
  }

  return {
    prep,
    session,
    playback,
    stepCompute() {
      return ops.step();
    },
    play() {
      userMoved = true;
      playback.play();
      // A restart from the end rewinds the tool playback to 0; the
      // session grid follows (a backward seek to the empty grid).
      if (session.state.move !== playback.state.index) {
        ops.seek(playback.state.index);
      }
    },
    pause() {
      playback.pause();
    },
    setSpeed(speed: number) {
      playback.setSpeed(speed);
    },
    tick(dtSeconds: number) {
      if (playback.state.playing) playback.tick(dtSeconds);
      const st0 = ops.status();
      const frontier = st0.frontierMove;
      // The clamp is on the INDEX only — no grid work per frame (see
      // the header note): the grid follows through syncStock().
      const requested = playback.state.index;
      const hitFrontier = requested > frontier;
      if (hitFrontier) {
        playback.seek(frontier);
        // playback.tick stops the clock when the index runs past the
        // end (it cannot know the frontier); a clamped playhead is
        // still playing — parked at the frontier until the next slice
        // extends it. play() does not reset here: the index is the
        // frontier, below the end while the sim is incomplete.
        if (!st0.complete) playback.play();
      }
      const st = status();
      return {
        playheadMove: playback.state.index,
        frontierMove: frontier,
        hitFrontier,
        waitingAtFrontier: st.waitingAtFrontier,
      };
    },
    seek(move: number) {
      userMoved = true;
      const rep = ops.seek(move);
      playback.seek(rep.targetMove);
      return rep;
    },
    jumpToOperation(opIndex: number) {
      userMoved = true;
      playback.jumpToOperation(opIndex);
      const rep = ops.seek(playback.state.index);
      if (rep.held) playback.seek(rep.targetMove);
      return rep;
    },
    syncStock() {
      const rep = ops.seek(playback.state.index);
      if (rep.held) playback.seek(rep.targetMove);
      return rep;
    },
    seekToEndIfUnplayed() {
      if (userMoved || playback.state.playing) return null;
      if (!ops.status().complete) return null;
      const rep = ops.seek(session.totalMoves);
      playback.seek(rep.targetMove);
      return rep;
    },
    status,
  };
}

/** Create the driver for a prepared sim, wrapping the view's own
 * playback instance (one playhead — see the header note). The
 * session is the CPU ProgressivePlayback session; stepCompute is
 * synchronous. */
export function createProgplayDriver(
  prep: PreparedSim,
  playback: ReturnType<typeof createPlayback>,
): ProgplayDriver {
  const session = createProgressivePlayback(prep);
  return buildDriver(prep, playback, session, {
    status: () => playbackStatus(session),
    step: () => stepPlayback(session),
    seek: (move) => seekPlayback(session, move),
  });
}

/** Create the driver for a prepared sim on the GPU session,
 * wrapping the view's own playback instance (one playhead — see
 * the header note). The session is the GpuProgressivePlayback
 * session, created from the caller's device (the view's
 * requestGpuDevice); stepCompute is async — a slice is GPU
 * dispatches + readbacks, so the view awaits it between
 * macrotasks. The caller owns the device; dispose the session
 * (disposeGpuPlayback) when the run is done or abandoned. */
export function createGpuProgplayDriver(
  prep: PreparedSim,
  playback: ReturnType<typeof createPlayback>,
  device: GPUDevice,
): GpuProgplayDriver {
  const session = createGpuProgressivePlayback(prep, device);
  return buildDriver(prep, playback, session, {
    status: () => playbackStatusGpu(session),
    step: () => stepPlaybackGpu(session),
    seek: (move) => seekPlaybackGpu(session, move),
  });
}
