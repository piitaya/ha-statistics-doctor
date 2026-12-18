"""Onboard the dev instance and add the integration."""

import asyncio
import json
from pathlib import Path
import secrets
import sys

import aiohttp

URL = "http://127.0.0.1:18123"
CLIENT_ID = f"{URL}/"
CREDENTIALS = Path(__file__).parent.parent / "dev-config" / "dev-credentials.json"


async def main() -> None:
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{URL}/api/onboarding") as resp:
            steps = await resp.json()
        if all(step["done"] for step in steps):
            sys.exit("Already onboarded")

        password = secrets.token_urlsafe(16)
        async with session.post(
            f"{URL}/api/onboarding/users",
            json={
                "client_id": CLIENT_ID,
                "name": "Dev",
                "username": "dev",
                "password": password,
                "language": "fr",
            },
        ) as resp:
            resp.raise_for_status()
            auth_code = (await resp.json())["auth_code"]

        async with session.post(
            f"{URL}/auth/token",
            data={
                "client_id": CLIENT_ID,
                "grant_type": "authorization_code",
                "code": auth_code,
            },
        ) as resp:
            resp.raise_for_status()
            access_token = (await resp.json())["access_token"]

        headers = {"Authorization": f"Bearer {access_token}"}
        for step, payload in (
            ("core_config", {}),
            ("analytics", {}),
            ("integration", {"client_id": CLIENT_ID, "redirect_uri": CLIENT_ID}),
        ):
            async with session.post(
                f"{URL}/api/onboarding/{step}", json=payload, headers=headers
            ) as resp:
                resp.raise_for_status()

        async with session.ws_connect(f"{URL}/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": access_token})
            await ws.receive_json()
            await ws.send_json(
                {
                    "id": 1,
                    "type": "auth/long_lived_access_token",
                    "client_name": "dev scripts",
                    "lifespan": 365,
                }
            )
            token = (await ws.receive_json())["result"]

        headers = {"Authorization": f"Bearer {token}"}
        async with session.post(
            f"{URL}/api/config/config_entries/flow",
            json={"handler": "statistics_doctor"},
            headers=headers,
        ) as resp:
            flow = await resp.json()
        if flow.get("type") == "form":
            async with session.post(
                f"{URL}/api/config/config_entries/flow/{flow['flow_id']}",
                json={},
                headers=headers,
            ) as resp:
                flow = await resp.json()
        print("Integration:", flow.get("type"))

        CREDENTIALS.write_text(
            json.dumps({"username": "dev", "password": password, "token": token})
        )


asyncio.run(main())
