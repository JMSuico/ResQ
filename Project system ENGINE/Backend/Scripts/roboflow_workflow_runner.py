#!/usr/bin/env python3
"""
ResQTrack Roboflow Serverless & Dataset Inference Runner (inference-sdk >= 1.5.0).
Executes header-authenticated Roboflow Workflows (--workspace + --workflow) with
15-minute workflow caching OR direct Roboflow dataset model inference (--model-id)
for incident accident detection (accident-and-non-accident-label-image-dataset/14),
face detection (person-faces/5, classes: "face"), and Philippine IDs (yolov8-ctdd4/philippine-ids).
Zero emojis, pure ASCII JSON output on stdout.
"""

import argparse
import json
import os
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Roboflow Serverless Workflow or Dataset Model via inference-sdk")
    parser.add_argument("--api-url", default="https://serverless.roboflow.com")
    parser.add_argument("--workspace", default="")
    parser.add_argument("--workflow", default="")
    parser.add_argument("--model-id", default="")
    parser.add_argument("--image", required=True)
    parser.add_argument("--classes", default="")
    parser.add_argument("--use-cache", default="true")
    args = parser.parse_args()

    api_key = os.environ.get("ROBOFLOW_API_KEY", "").strip()
    if not api_key:
        print(json.dumps({"error": "MISSING_ROBOFLOW_API_KEY"}))
        return 2

    if not os.path.exists(args.image):
        print(json.dumps({"error": "MISSING_IMAGE_FILE"}))
        return 3

    workspace = str(args.workspace or "").strip()
    workflow = str(args.workflow or "").strip()
    model_id = str(args.model_id or "").strip().lstrip("/")
    has_workflow = bool(workspace and workflow)
    if not has_workflow and not model_id:
        print(json.dumps({"error": "MISSING_WORKFLOW_OR_MODEL_ID"}))
        return 5

    try:
        import inspect
        from inference_sdk import InferenceHTTPClient, InferenceConfiguration
    except ImportError as exc:
        print(json.dumps({"error": f"INFERENCE_SDK_NOT_INSTALLED: {exc}"}))
        return 4

    use_cache_flag = str(args.use_cache).strip().lower() in ("1", "true", "yes")

    try:
        client = InferenceHTTPClient(
            api_url=args.api_url,
            api_key=api_key,
        )
        cfg_params = inspect.signature(InferenceConfiguration).parameters
        if "api_key_transport" not in cfg_params:
            print(json.dumps({"error": "INFERENCE_SDK_HEADER_AUTH_UNSUPPORTED: inference-sdk >= 1.5.0 is required for api_key_transport='header'."}))
            return 4

        client = client.configure(
            InferenceConfiguration(
                api_key_transport="header"  # header-based auth (inference v1.5.0+)
            )
        )

        if has_workflow:
            workflow_params = {"classes": args.classes} if str(args.classes or "").strip() else {}
            result = client.run_workflow(
                workspace_name=workspace,
                workflow_id=workflow,
                images={
                    "image": args.image,
                },
                parameters=workflow_params,
                use_cache=use_cache_flag,  # cache workflow definition for 15 minutes
            )
        else:
            result = client.infer(
                args.image,
                model_id=model_id,
            )

        print(json.dumps(result, default=str))
        return 0
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
