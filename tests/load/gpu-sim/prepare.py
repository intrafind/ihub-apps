#!/usr/bin/env python3
# SPDX-FileCopyrightText: IntraFind Software AG
# SPDX-License-Identifier: LicenseRef-iHub-Apps
"""Turns a recording into a replay trace: tokens counted, prompts as hash chains.

    python tests/load/gpu-sim/prepare.py --qwen DIR --traces DIR [--preserve-thinking]

For every run `<name>.jsonl` in the trace directory it writes into
`<name>.trace.json` the sessions with, per model call, the prompt length, the
answer length and the chained hash of every 16 tokens of prompt + answer. Two
prompts share a prefix of n x 16 tokens exactly when their n-th hashes are equal,
so the replay can use any cache block size that is a multiple of 16.
"""

import argparse
import base64
import glob
import hashlib
import json
import os
import re
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from qwen import Qwen  # noqa: E402

UNIT = 16
CUT_MS = 15_000


def chain(ids):
    """48-bit chained hashes, one per full unit of 16 tokens, as bytes."""
    digest = hashlib.blake2b(digest_size=6)
    out = bytearray()
    raw = b"".join(token.to_bytes(4, "little") for token in ids)
    for start in range(0, len(ids) // UNIT * UNIT * 4, UNIT * 4):
        digest.update(raw[start : start + UNIT * 4])
        out += digest.digest()
    return bytes(out)


def text_of(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    return "".join(part.get("text", "") for part in content or [])


def sessions_of(records):
    """Chains calls to chats: a call belongs to the chat whose last answer it carries."""
    by_answer = {}
    sessions = []
    for record in records:
        messages = record["body"]["messages"]
        answers = [text_of(m) for m in messages if m["role"] == "assistant"]
        session = by_answer.get(answers[-1].strip()) if answers else None
        if session is None:
            session = {"start": record["t"], "calls": [], "orphan": bool(answers)}
            sessions.append(session)
        session["calls"].append(record)
        by_answer[record["answer"].strip()] = session
    return sessions


def project_of(record):
    """Name of the prepared project a chat is in: shared ones and those of one user."""
    found = re.search(r'name="(LT-chat [^"]+)"', text_of(record["body"]["messages"][0]))
    return found.group(1) if found else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--qwen", required=True)
    parser.add_argument("--traces", required=True)
    parser.add_argument("--preserve-thinking", action="store_true")
    args = parser.parse_args()
    qwen = Qwen(args.qwen, args.preserve_thinking)
    suffix = ".preserve.trace.json" if args.preserve_thinking else ".trace.json"
    for path in sorted(glob.glob(os.path.join(args.traces, "*.jsonl"))):
        name = os.path.basename(path)[: -len(".jsonl")]
        with open(path, encoding="utf-8") as f:
            records = [json.loads(line) for line in f]
        if not records:
            continue
        end = records[-1]["t"]
        sessions = sessions_of(records)
        kept = [s for s in sessions if s["start"] <= end - CUT_MS and not s["orphan"]]
        out = []
        for session in kept:
            calls = []
            for record in session["calls"]:
                body = record["body"]
                prompt = qwen.prompt_ids(body)
                answer = qwen.answer_ids(record["answer"])
                users = sum(m["role"] == "user" for m in body["messages"])
                calls.append(
                    {
                        "turn": users,
                        "prompt": len(prompt),
                        "output": len(answer),
                        "hashes": base64.b64encode(chain(prompt + answer)).decode(),
                    }
                )
            out.append({"project": project_of(session["calls"][0]), "calls": calls})
        target = os.path.join(args.traces, name + suffix)
        with open(target, "w", encoding="utf-8") as f:
            json.dump({"name": name, "unit": UNIT, "sessions": out}, f)
        orphans = sum(s["orphan"] for s in sessions)
        print(
            f"{name}: {len(records)} calls, {len(sessions)} chats, "
            f"{len(kept)} used, {orphans} not matched to a chat"
        )


if __name__ == "__main__":
    main()
