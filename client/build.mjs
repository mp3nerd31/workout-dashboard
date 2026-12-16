// Client bundle for the web artifact.
// Bundling is owned by the SDK so every artifact produces the canonical output.
import { buildClient } from "@hatch/space-sdk/build";

await buildClient();
