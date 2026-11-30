import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({
    name: "OX",
    status: "ok",
    mode: "preview",
    capabilities: {
      authenticatedWorkspaces: false,
      persistentStorage: false,
      liveResearchProviders: false,
      socialPublishing: false,
    },
  });
}
