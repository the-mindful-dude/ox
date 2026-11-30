# OX Web

The web client is the primary responsive workspace. It owns routes, layout, client-side form state and API presentation only.

It must call the shared application API for workspace data, research, content, approvals, agent conversations and schedules. It must not contain provider credentials, provider SDK calls, SQL, publishing policy or duplicate domain transitions.

The current interactive MVP is hosted in Floot and is being synchronized into this repository. This directory becomes its independently buildable web application after source synchronization.
