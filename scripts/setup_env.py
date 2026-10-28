"""Create backend/.env from backend/.env.example with fresh random secrets.

Usage (from the project root):
    python scripts/setup_env.py            # creates backend/.env if it does not exist
    python scripts/setup_env.py --force    # overwrite an existing backend/.env (new secrets!)

Changing AADHAAR_PEPPER later makes stored Aadhaar hashes unverifiable, and changing
JWT_SECRET signs everyone out, so --force asks for confirmation.
"""

import secrets
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent / "backend"
EXAMPLE = BACKEND / ".env.example"
TARGET = BACKEND / ".env"


def main() -> int:
    force = "--force" in sys.argv
    if TARGET.exists() and not force:
        print(f"{TARGET} already exists. Nothing changed. (Use --force to replace it.)")
        return 0
    if TARGET.exists() and force:
        answer = input("Replace backend/.env with NEW secrets? Everyone will be signed out. Type yes: ")
        if answer.strip().lower() != "yes":
            print("Cancelled.")
            return 1

    lines = []
    for line in EXAMPLE.read_text(encoding="utf-8").splitlines():
        if line.startswith("JWT_SECRET="):
            line = f"JWT_SECRET={secrets.token_urlsafe(48)}"
        elif line.startswith("AADHAAR_PEPPER="):
            line = f"AADHAAR_PEPPER={secrets.token_urlsafe(32)}"
        lines.append(line)
    TARGET.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Created {TARGET} with new random JWT_SECRET and AADHAAR_PEPPER.")
    print("Edit MONGO_URI in that file if you use MongoDB Atlas instead of a local MongoDB.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
