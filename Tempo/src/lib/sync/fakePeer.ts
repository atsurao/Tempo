/**
 * The test-facing name for the shared replica.
 *
 * The implementation lives in `replica.ts` because the Mac agent runs it, and
 * this shim is deliberate: the convergence suite keeps driving the exact class
 * the agent uses, so a change that breaks the agent breaks these tests first.
 */
export {
  SyncBootstrapError,
  SyncReplica as FakePeer,
  type ReplicaDump as FakePeerDump,
  type ReplicaOptions as FakePeerOptions,
  type ReplicaTx as FakeTx,
} from "./replica";
