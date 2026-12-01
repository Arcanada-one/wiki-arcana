"""Decode one HTTP 200 JSON object followed by curl's status trailer."""

import json
import sys


def unique_object(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("duplicate object key")
        result[key] = value
    return result


def reject_constant(_value):
    raise ValueError("non-JSON constant")


def main():
    body, separator, status = sys.stdin.buffer.read().rpartition(b"\n")
    try:
        if not separator or status != b"200" or b"\x00" in body:
            raise ValueError("invalid HTTP frame")
        document = json.loads(body.decode("utf-8"), object_pairs_hook=unique_object,
                              parse_constant=reject_constant)
        if not isinstance(document, dict):
            raise ValueError("expected a JSON object")
        output = json.dumps(document, allow_nan=False, separators=(",", ":"))
    except (ValueError, RecursionError):
        print("Invalid HTTP JSON response", file=sys.stderr)
        return 1
    print(output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
