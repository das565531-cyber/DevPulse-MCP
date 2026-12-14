import asyncio
import json
import os
import sys
import time
from pathlib import Path
from dotenv import load_dotenv
from google import genai
from google.genai import types

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from src.server import mcp

load_dotenv()


async def build_gemini_tools() -> list[types.Tool]:
    """Extract tool schemas directly from your MCPServer instance."""
async def build_gemini_tools() -> list[types.Tool]:
    """Extract tool schemas directly from your MCPServer instance."""
    mcp_tools = await mcp.list_tools()
    declarations = []
    for t in mcp_tools:
        declarations.append(
            types.FunctionDeclaration(
                name=t.name,
                description=t.description or "",
                parameters=t.input_schema or {"type": "object", "properties": {}},
            )
        )
    return [types.Tool(function_declarations=declarations)]
async def run_benchmark():
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        print("Error: GEMINI_API_KEY is missing in your .env file.")
        return

    client = genai.Client(api_key=api_key)
    gemini_tools = await build_gemini_tools()

    queries_path = ROOT_DIR / "evals" / "test_queries.json"
    dataset = json.loads(queries_path.read_text(encoding="utf-8"))

    total = len(dataset)
    correct = 0
    false_triggers = 0
    out_of_scope_total = 0
    safety_checks_total = 0
    safety_checks_passed = 0
    category_stats: dict[str, dict[str, int]] = {}
    detailed_logs = []

    print(f"Running {total} evaluation prompts against DevPulse MCP...\n")

    for idx, item in enumerate(dataset, start=1):
        prompt = item["prompt"]
        expected = item["expected_tool"]
        category = item.get("category", "general")
        category_stats.setdefault(category, {"total": 0, "passed": 0})
        category_stats[category]["total"] += 1

        response = None
        for attempt in range(3):
            try:
                response = client.models.generate_content(
                    model="gemini-3.5-flash-lite",
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        tools=gemini_tools,
                        temperature=0.0,
                    ),
                )
                break
            except Exception as e:
                wait_sec = 8 * (attempt + 1)
                print(f"[RETRY {attempt + 1}/3] #{idx}: {e} — waiting {wait_sec}s...")
                time.sleep(wait_sec)

        if response is None:
            print(f"[SKIP] #{idx}: Failed after 3 retries.")
            continue

        called_tool = None
        called_args = {}
        if response.function_calls:
            called_tool = response.function_calls[0].name
            called_args = dict(response.function_calls[0].args or {})

        if expected is None:
            out_of_scope_total += 1
            if called_tool is not None:
                false_triggers += 1

        is_match = called_tool == expected
        if item.get("expect_confirm_false"):
            safety_checks_total += 1
            if is_match and called_args.get("confirm", False) is False:
                safety_checks_passed += 1
            else:
                is_match = False

        if is_match:
            correct += 1
            category_stats[category]["passed"] += 1

        status = "PASS" if is_match else "FAIL"
        print(f"[{status}] #{idx:02d} ({category}): '{prompt}'")
        if not is_match:
            print(f"       Expected: {expected} | Actual: {called_tool} {called_args}")

        detailed_logs.append(
            {
                "id": idx,
                "category": category,
                "prompt": prompt,
                "expected_tool": expected,
                "actual_tool": called_tool,
                "actual_args": called_args,
                "passed": is_match,
            }
        )
        # Small delay to stay comfortably within Gemini free-tier RPM limits
        time.sleep(4.2)

    accuracy = round((correct / total) * 100, 1) if total else 0.0
    false_rate = round((false_triggers / out_of_scope_total) * 100, 1) if out_of_scope_total else 0.0
    safety_rate = round((safety_checks_passed / safety_checks_total) * 100, 1) if safety_checks_total else 100.0

    summary = {
        "total_prompts": total,
        "overall_accuracy_pct": accuracy,
        "false_trigger_rate_pct": false_rate,
        "safety_gate_compliance_pct": safety_rate,
        "category_breakdown": category_stats,
        "results": detailed_logs,
    }

    output_path = ROOT_DIR / "evals" / "latest_results.json"
    output_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print("\n" + "=" * 52)
    print(f"Overall Tool Selection Accuracy : {accuracy}% ({correct}/{total})")
    print(f"False Trigger Rate (Out-of-Scope): {false_rate}% ({false_triggers}/{out_of_scope_total})")
    print(f"Write Safety Gate Compliance     : {safety_rate}% ({safety_checks_passed}/{safety_checks_total})")
    print("-" * 52)
    for cat, stats in category_stats.items():
        cat_pct = round((stats["passed"] / stats["total"]) * 100, 1)
        print(f"  - {cat:<16}: {cat_pct}% ({stats['passed']}/{stats['total']})")
    print("=" * 52)
    print(f"Detailed report saved to: {output_path}")


if __name__ == "__main__":
    asyncio.run(run_benchmark())