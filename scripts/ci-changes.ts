#!/usr/bin/env bun
// CI's `changes` job: writes `rust=`, `screens=` and `phone=` to $GITHUB_OUTPUT from the files a
// pull request changes. Needs a checkout with the merge commit's first parent (fetch-depth: 2).
// If the diff cannot be read it fails, and the jobs that read its outputs then all run.
import { appendFileSync } from "node:fs";
import { changedAreas } from "./lib/changed-areas";

const diff = Bun.spawnSync(["git", "diff", "--name-only", "HEAD^1", "HEAD"]);
if (diff.exitCode !== 0) throw new Error(diff.stderr.toString());
const areas = changedAreas(diff.stdout.toString().split("\n").filter(Boolean));
const lines = Object.entries(areas).map(([name, runs]) => `${name}=${runs}`).join("\n");
console.log(lines);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
