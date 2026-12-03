import {readFile, stat} from "node:fs/promises";
import {join, resolve} from "node:path";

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

const lookMinutes = [90,180];
const confirmationName = "duel-promotion-confirmation-v1";
const finiteFields = (row, keys) => Object.fromEntries(
  keys.filter(key=>Number.isFinite(row?.[key])).map(key=>[key,row[key]]));
const utc = value => typeof value==="string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;
const counts = ["wins","losses","draws","games","pairs"];
function founderResult(raw,runId) {
  if (raw?.runId!==runId || raw.complete!==true) return null;
  const lanes={};
  for (const id of ["duel","buddy"]) {
    const lane=raw.lanes?.[id];
    if (!lane?.complete || !["identical","evaluated"].includes(lane.status)) continue;
    const result={status:lane.status,...finiteFields(lane,["gamesPlayed","plannedPairs"])};
    if (lane.status==="evaluated" && lane.metrics) {
      result.metrics=finiteFields(lane.metrics,[...counts,"winRate","score","twoSidedP"]);
      const ci=lane.metrics.pairedScore95Bootstrap;
      if (Array.isArray(ci) && ci.length===2 && ci.every(Number.isFinite))
        result.metrics.score95=ci;
    }
    lanes[id]=result;
  }
  return {evaluatedAt:utc(raw.evaluatedAt),lanes};
}
function lookStatus(raw,runId) {
  if (raw?.runId!==runId || !Array.isArray(raw.looks)) return null;
  return lookMinutes.flatMap(minutes=>{
    const src=raw.looks.find(row=>row?.look===minutes);
    if (!src || !["awaiting epoch","pinned","failed","deadline","complete"].includes(src.status)) return [];
    const row={minutes,status:src.status,...finiteFields(src,["epoch","finishedGames"])};
    if (src.status==="complete" && src.metrics) {
      row.metrics=finiteFields(src.metrics,[...counts,"scoreRate","winRate","challengerOneSidedP","alpha"]);
      if (typeof src.metrics.confirmedAtPrespecifiedAlpha==="boolean")
        row.metrics.confirmed=src.metrics.confirmedAtPrespecifiedAlpha;
    }
    return [row];
  });
}
function lookProgress(raw) {
  if (!["running","deadline","complete"].includes(raw?.status)) return null;
  return {status:raw.status,...finiteFields(raw,["finishedGames","scheduled","gamesPerMinute","estimatedRemainingSeconds"])};
}
function confirmationReceipt(raw,runId) {
  if (raw?.schema!==confirmationName || raw.runId!==runId || raw.format!=="duel" ||
      raw.sourceLook!==180 || typeof raw.qualified!=="boolean") return null;
  return {qualified:raw.qualified,...finiteFields(raw,[...counts,"pairedOneSidedP"])};
}
function adoptionReceipt(raw,runId) {
  if (raw?.schema!=="independent-duel-adoption-v1" || raw.runId!==runId ||
      !["promoted","rejected","superseded"].includes(raw.status) || raw.promoted!==(raw.status==="promoted")) return null;
  return {status:raw.status,adopted:raw.promoted};
}
function promotionStatus(receipt,progress,adoption) {
  if (!receipt && !progress && !adoption) return null;
  const status=receipt?"complete":progress?.status==="complete"?"checking results":progress?.status??"awaiting receipt";
  return {status,...finiteFields(progress,["finishedGames","scheduled"]),
    ...(receipt?{...receipt,...(Number.isFinite(receipt.games)?{finishedGames:receipt.games}:{})}:{}),
    ...(adoption?{adoption}:{})};
}

export function trainingStatusReader(dataDir, runsDir=process.env.OPAI_DUAL_RUNS_DIR || "D:/OP-Sim-Game/training/dual-history/runs") {
  const path = join(dataDir, "training", "dual-history", "status.json");
  let previous;
  let selected;
  const files=new Map();
  async function optional(file,project) {
    try {
      const {mtimeMs,size}=await stat(file), key=mtimeMs+"/"+size;
      if (files.get(file)?.key===key) return files.get(file).data;
      const data=project(JSON.parse(await readFile(file,"utf8")));
      files.set(file,{key,data});return data;
    } catch(error) {
      if (error.code==="ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }
  return async () => {
    try {
      const {mtimeMs, size} = await stat(path);
      if (previous?.mtime!==mtimeMs || previous.size!==size) {
        const data=publicTrainingStatus(JSON.parse(await readFile(path, "utf8")));
        previous={mtime:mtimeMs,size,data};
      }
      const {data}=previous;
      const validId=typeof data.runId==="string" && /^[a-z0-9_-]{1,128}$/i.test(data.runId);
      // Paths in a report (including checkpoint and trace paths) are never followed.
      if (!validId || typeof data.storagePath!=="string" || resolve(data.storagePath)!==resolve(runsDir,data.runId)) {
        const {storagePath,...safe}=data;
        return safe;
      }
      if (selected!==data.runId) {files.clear();selected=data.runId;}
      const root=join(runsDir,data.runId);
      const checks=join(root,"duel-small-gains-v1");
      const confirmation=join(root,confirmationName);
      const [founder,looks,receipt,confirmProgress,adoption,...progress]=await Promise.all([
        optional(join(root,"final-evaluation.json"),r=>founderResult(r,data.runId)),
        optional(join(checks,"status.json"),r=>lookStatus(r,data.runId)),
        optional(join(confirmation,"receipt.json"),r=>confirmationReceipt(r,data.runId)),
        optional(join(confirmation,"confirmation","progress.json"),lookProgress),
        optional(join(root,"duel","adoptions",confirmationName,"result.json"),r=>adoptionReceipt(r,data.runId)),
        ...lookMinutes.map(minutes=>optional(join(checks,"minute-"+minutes,"progress.json"),lookProgress)),
      ]);
      const scheduled=(looks??[]).map(row=>{
        const p=progress[lookMinutes.indexOf(row.minutes)];
        if (!p || row.status==="complete" || row.status==="awaiting epoch") return row;
        const count=Math.max(row.finishedGames??0,p.finishedGames??0);
        const state=["failed","deadline"].includes(row.status)?row.status:p.status==="complete"?"checking results":p.status;
        return {...row,...p,status:state,finishedGames:count};
      });
      const promotion=promotionStatus(receipt,confirmProgress,adoption);
      return {...data,evaluations:{founder,looks:scheduled,...(promotion?{promotion}:{})}};
    } catch (error) {
      if (error.code === "ENOENT") return {status:"idle", lanes:{}, hardware:{}};
      throw error;
    }
  };
}
