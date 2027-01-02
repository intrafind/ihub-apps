# SPDX-FileCopyrightText: IntraFind Software AG
# SPDX-License-Identifier: LicenseRef-iHub-Apps
"""Qwen3.6 prompt tokens exactly as vLLM counts them: real chat template, real tokenizer.

Needs `pip install transformers tokenizers jinja2` in an environment of your own
and the files tokenizer.json, tokenizer_config.json and chat_template.jinja of
Qwen/Qwen3.6-35B-A3B-FP8 in one directory (QWEN_DIR).

Run as a script it is the token counter of `serve.mjs`: one JSON request body
per line in, one line `{"ids": [...]}` or `{"error": "..."}` out. A line
`{"answer": "text"}` gives the tokens of an answer and the text of each.
"""

import base64
import json
import os
import struct
import sys
import warnings

os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
warnings.filterwarnings("ignore")


def image_tokens(url):
    """One token per 32x32 pixels of a PNG (the merged patch of the vision tower)."""
    try:
        head = base64.b64decode(url.split(",", 1)[1][:64] + "==")
        if head[:4] == b"\x89PNG":
            width, height = struct.unpack(">II", head[16:24])
            return max(1, round(width / 32) * round(height / 32))
    except (IndexError, ValueError, struct.error):
        pass
    return 1200


class Qwen:
    def __init__(self, directory, preserve_thinking=False):
        from transformers import AutoTokenizer

        self.tokenizer = AutoTokenizer.from_pretrained(directory)
        with open(os.path.join(directory, "chat_template.jinja"), encoding="utf-8") as f:
            self.template = f.read()
        self.preserve_thinking = preserve_thinking
        self.pad = self.tokenizer.convert_tokens_to_ids("<|image_pad|>")

    def prompt_ids(self, body):
        messages = []
        images = []
        for message in body["messages"]:
            message = dict(message)
            for part in message["content"] if isinstance(message.get("content"), list) else []:
                if part.get("type") == "image_url":
                    images.append(image_tokens(part["image_url"]["url"]))
            calls = []
            for call in message.get("tool_calls") or []:
                function = dict(call["function"])
                if isinstance(function.get("arguments"), str):
                    function["arguments"] = json.loads(function["arguments"] or "{}")
                calls.append({**call, "function": function})
            if calls:
                message["tool_calls"] = calls
            messages.append(message)
        kwargs = dict(body.get("chat_template_kwargs") or {})
        if self.preserve_thinking:
            kwargs["preserve_thinking"] = True
        text = self.tokenizer.apply_chat_template(
            messages,
            tools=body.get("tools") or None,
            chat_template=self.template,
            add_generation_prompt=True,
            tokenize=False,
            **kwargs,
        )
        ids = self.tokenizer(text, add_special_tokens=False)["input_ids"]
        if not images:
            return ids
        out = []
        for token in ids:
            out.extend([token] * images.pop(0) if token == self.pad and images else [token])
        return out

    def answer_ids(self, text):
        return self.tokenizer(text + "<|im_end|>", add_special_tokens=False)["input_ids"]


def main():
    qwen = Qwen(os.environ["QWEN_DIR"])
    for line in sys.stdin:
        try:
            request = json.loads(line)
            if "answer" in request:
                text = request["answer"]
                coded = qwen.tokenizer(text, add_special_tokens=False, return_offsets_mapping=True)
                starts = [start for start, _ in coded["offset_mapping"]] + [len(text)]
                starts[0] = 0
                pieces = [text[a:b] for a, b in zip(starts, starts[1:])]
                reply = {"ids": qwen.answer_ids(text), "pieces": pieces + [""]}
            else:
                reply = {"ids": qwen.prompt_ids(request)}
        except Exception as error:  # noqa: BLE001 - reported to the caller
            reply = {"error": str(error)}
        print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    main()
