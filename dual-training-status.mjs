import {readFile, stat} from "node:fs/promises";
import {join} from "node:path";

function publicFields(source, names) {
  const result = {};
  for (const name of names) {
    const value = source?.[name];
    if (typeof value === "string") result[name] = value.slice(0, 750);
    else if (Number.isFinite(value) || typeof value === "boolean") result[name] = value;
  }
  return result;
}

const laneFields = ["phase", "epoch", "games", "decisions", "champion", "promotions", "workers",
  "inFlight", "decisionsPerSecond", "optimization", "bottleneck", "podCount", "firstPod", "learnerVersion","learnerSteps"];
const sensitivityFields = ["validationHistoryTV","validationActionStatusTV","validationApproxKL","ablationDecisions"];
const historyFields = ["epoch", "games", "decisions", "rate", "winRate", "promoted", "gateGames", "gateWins",
  "podCount", "learnerSteps", ...sensitivityFields];
const hardwareFields = ["cpuPercent", "ramPercent", "ramAvailableGiB", "gpuPercent", "vramUsedMiB",
  "vramTotalMiB", "gpuClockMHz","gpuWatts","gpuPowerLimitWatts"];

// Only publish telemetry. Source records and diagnostics may contain private player data.
export function publicTrainingStatus(source) {
  const output = publicFields(source, ["runId","status","startedAt","endsAt","updatedAt","durationSeconds","storagePath"]);
  output.hardware = publicFields(source.hardware, hardwareFields);
  output.lanes = {};
  for (const id of ["duel", "buddy"]) {
    if (!source.lanes?.[id]) continue;
    const lane = source.lanes[id];
    output.lanes[id] = {
      ...publicFields(lane, laneFields),
      lastGate: publicFields(lane.lastGate, ["wins","losses","draws","games","promoted"]),
      ...(lane.lastProposal?.combined ? {lastProposal: {
        ...publicFields(lane.lastProposal, ["promoted","status","finishedAt"]),
        ...publicFields(lane.lastProposal.combined, ["wins","losses","draws","games"]),
      }} : {}),
      lastFit: publicFields(lane.lastFit,sensitivityFields),
      history: Array.isArray(lane.history) ? lane.history.map(row => publicFields(row, historyFields)) : [],
    };
  }
  if (source.error) output.error = "The trainer reported an error. Check the local run log.";
  return output;
}

export function trainingStatusReader(dataDir) {
  const path = join(dataDir, "training", "dual-history", "status.json");
  let previous;
  return async () => {
    try {
      const {mtimeMs, size} = await stat(path);
      if (previous?.mtime === mtimeMs && previous.size === size) return previous.data;
      const data = publicTrainingStatus(JSON.parse(await readFile(path, "utf8")));
      previous = {mtime:mtimeMs, size, data};
      return data;
    } catch (error) {
      if (error.code === "ENOENT") return {status:"idle", lanes:{}, hardware:{}};
      throw error;
    }
  };
}
