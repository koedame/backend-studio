# next-app

Live target for the **Routes** area and the Variables screen's client-exposure
lint. Open this folder and Backend Studio reconstructs the route map from the
file conventions (App Router + a leftover Pages Router page), including:

- render declarations (`force-static`, `revalidate`, `"use client"`, `edge`)
- API methods exported from `route.ts`
- the "no method export" warning (`app/api/health/route.ts`)
- a public-prefix env var that looks like a secret (`.env.local`)

No install or running server needed — everything is read statically.
