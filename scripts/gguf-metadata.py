#!/usr/bin/env python3
"""Print GGUF metadata without loading model tensors or third-party packages."""

import json
import struct
import sys


SCALARS = {
    0: ("B", 1),
    1: ("b", 1),
    2: ("H", 2),
    3: ("h", 2),
    4: ("I", 4),
    5: ("i", 4),
    6: ("f", 4),
    7: ("?", 1),
    10: ("Q", 8),
    11: ("q", 8),
    12: ("d", 8),
}


def unpack(handle, fmt):
    size = struct.calcsize("<" + fmt)
    data = handle.read(size)
    if len(data) != size:
        raise EOFError("unexpected end of GGUF metadata")
    return struct.unpack("<" + fmt, data)[0]


def read_string(handle):
    length = unpack(handle, "Q")
    return handle.read(length).decode("utf-8", errors="replace")


def read_value(handle, value_type, keep=True):
    if value_type in SCALARS:
        fmt, size = SCALARS[value_type]
        if keep:
            return unpack(handle, fmt)
        handle.seek(size, 1)
        return None
    if value_type == 8:
        value = read_string(handle)
        return value if keep else None
    if value_type == 9:
        item_type = unpack(handle, "I")
        count = unpack(handle, "Q")
        if keep and count <= 128:
            return [read_value(handle, item_type, True) for _ in range(count)]
        for _ in range(count):
            read_value(handle, item_type, False)
        return {"array_items": count, "item_type": item_type} if keep else None
    raise ValueError(f"unsupported GGUF value type {value_type}")


def main():
    path = sys.argv[1]
    wanted_prefixes = (
        "general.",
        "qwen3moe.",
        "qwen3_moe.",
        "qwen3.",
        "tokenizer.chat_template",
    )
    with open(path, "rb") as handle:
        if handle.read(4) != b"GGUF":
            raise SystemExit("not a GGUF file")
        version = unpack(handle, "I")
        tensor_count = unpack(handle, "Q")
        metadata_count = unpack(handle, "Q")
        result = {
            "gguf.version": version,
            "gguf.tensor_count": tensor_count,
            "gguf.metadata_count": metadata_count,
        }
        for _ in range(metadata_count):
            key = read_string(handle)
            value_type = unpack(handle, "I")
            keep = key.startswith(wanted_prefixes)
            value = read_value(handle, value_type, keep)
            if keep:
                result[key] = value
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()

