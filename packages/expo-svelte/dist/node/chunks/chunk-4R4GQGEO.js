import {
  SANDBOX_URL,
  TOKEN_URL,
  privateKeyOf
} from "./chunk-BIZYUYN2.js";
import {
  hostOf,
  httpUrl
} from "./chunk-W4VUWICT.js";

// src/push/credentials.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
var variables = {
  fcmServiceAccount: "FCM_SERVICE_ACCOUNT",
  fcmBaseUrl: "FCM_BASE_URL",
  fcmTokenUrl: "FCM_TOKEN_URL",
  apnsKey: "APNS_KEY",
  apnsKeyId: "APNS_KEY_ID",
  apnsTeamId: "APNS_TEAM_ID",
  apnsProductionUrl: "APNS_PRODUCTION_URL",
  apnsSandboxUrl: "APNS_SANDBOX_URL"
};
var describeSource = (source) => source.file ? `the file ${source.path}` : "the variable's text";
var valueSet = (env, name) => {
  const value = env[name];
  return value === void 0 || value.trim() === "" ? void 0 : value;
};
function textOrFile(env, name, cwd, isText, kind) {
  const value = valueSet(env, name) ?? "";
  if (isText(value)) return { text: value, source: { file: false } };
  const path = resolve(cwd, value.trim());
  try {
    return { text: readFileSync(path, "utf8"), source: { file: true, path } };
  } catch (error) {
    const code = error.code;
    return { problem: `is neither ${kind} nor the path of a file that can be read (${code === "ENOENT" ? `no such file, from ${cwd}` : code ?? "unreadable"}): set it to ${kind} itself, or to the path of its file` };
  }
}
function urlOf(env, name) {
  const value = valueSet(env, name);
  if (value === void 0) return {};
  try {
    const url = new URL(value.trim());
    if (url.protocol === "http:" || url.protocol === "https:") return { url: value.trim() };
  } catch {
  }
  return { problem: `${name} must be an http or https URL` };
}
function readFcm(env, cwd) {
  const name = variables.fcmServiceAccount;
  if (valueSet(env, name) === void 0) return { state: "unset" };
  const read = textOrFile(env, name, cwd, (value) => /^\s*[{[]/.test(value), "the service account key's JSON");
  if ("problem" in read) return { state: "invalid", problem: `${name} ${read.problem}` };
  let parsed;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    return { state: "invalid", problem: `${name} (${describeSource(read.source)}) is not JSON: it must be the service account key's file as Google gave it` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { state: "invalid", problem: `${name} (${describeSource(read.source)}) must be the service account key's JSON object` };
  const account = parsed;
  for (const field of ["project_id", "client_email", "private_key"]) {
    if (typeof account[field] !== "string" || account[field] === "") return { state: "invalid", problem: `${name} (${describeSource(read.source)}) has no \`${field}\`: it is not a service account key` };
  }
  if (account.token_uri !== void 0 && typeof account.token_uri !== "string") return { state: "invalid", problem: `${name} (${describeSource(read.source)}) has a \`token_uri\` that is not a string` };
  if (typeof account.token_uri === "string") {
    try {
      httpUrl(account.token_uri, "token_uri");
    } catch {
      return { state: "invalid", problem: `${name} (${describeSource(read.source)}) has a \`token_uri\` that is not an http or https URL` };
    }
  }
  try {
    privateKeyOf(String(account.private_key), "RS256", `the private_key of ${name}`);
  } catch (error) {
    return { state: "invalid", problem: error instanceof Error ? error.message : String(error) };
  }
  const base = urlOf(env, variables.fcmBaseUrl);
  const token = urlOf(env, variables.fcmTokenUrl);
  const problem = base.problem ?? token.problem;
  if (problem) return { state: "invalid", problem };
  const tokenUrl = token.url ?? (typeof account.token_uri === "string" ? account.token_uri : TOKEN_URL);
  return {
    state: "ok",
    options: { serviceAccount: account, ...base.url ? { baseUrl: base.url } : {}, ...token.url ? { tokenUrl: token.url } : {} },
    projectId: String(account.project_id),
    clientEmail: String(account.client_email),
    source: read.source,
    tokenHost: hostOf(tokenUrl)
  };
}
var tenCharacters = /^[A-Za-z0-9]{10}$/;
function readApns(env, cwd) {
  const names = [variables.apnsKey, variables.apnsKeyId, variables.apnsTeamId];
  const unset = names.filter((name) => valueSet(env, name) === void 0);
  if (unset.length === names.length) return { state: "unset" };
  if (unset.length > 0) return { state: "invalid", problem: `${unset.join(" and ")} ${unset.length > 1 ? "are" : "is"} not set: APNs needs ${names.join(", ")} together` };
  const key = textOrFile(env, variables.apnsKey, cwd, (value) => value.includes("-----BEGIN"), "the .p8 key's PEM");
  if ("problem" in key) return { state: "invalid", problem: `${variables.apnsKey} ${key.problem}` };
  try {
    privateKeyOf(key.text, "ES256", variables.apnsKey);
  } catch (error) {
    return { state: "invalid", problem: error instanceof Error ? error.message : String(error) };
  }
  const keyId = (valueSet(env, variables.apnsKeyId) ?? "").trim();
  const teamId = (valueSet(env, variables.apnsTeamId) ?? "").trim();
  for (const [name, value] of [[variables.apnsKeyId, keyId], [variables.apnsTeamId, teamId]]) {
    if (!tenCharacters.test(value)) return { state: "invalid", problem: `${name} must be 10 letters and digits (it has ${value.length} characters)` };
  }
  const production = urlOf(env, variables.apnsProductionUrl);
  const sandbox = urlOf(env, variables.apnsSandboxUrl);
  const problem = production.problem ?? sandbox.problem;
  if (problem) return { state: "invalid", problem };
  return {
    state: "ok",
    options: { key: key.text, keyId, teamId, ...production.url ? { productionUrl: production.url } : {}, ...sandbox.url ? { sandboxUrl: sandbox.url } : {} },
    keyId,
    teamId,
    source: key.source,
    sandboxHost: hostOf(sandbox.url ?? SANDBOX_URL)
  };
}

export {
  variables,
  describeSource,
  readFcm,
  readApns
};
