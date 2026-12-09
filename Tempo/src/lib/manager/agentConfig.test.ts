import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../../../tempo-agent/src/config";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function files(settings: Record<string, unknown>, env: string) {
  const root = await mkdtemp(join(tmpdir(), "tempo-config-"));
  roots.push(root);
  const configPath = join(root, "agent.json");
  const envPath = join(root, "agent.env");
  await writeFile(configPath, JSON.stringify(settings), "utf8");
  await writeFile(envPath, env, "utf8");
  return { configPath, envPath };
}

describe("loadConfig", () => {
  it("treats blank env placeholders as unset", async () => {
    const { configPath, envPath } = await files(
      {
        baseUrl: "https://settings.test/v1",
        model: "settings-model",
        emailUser: "me@gmail.com",
      },
      "TEMPO_AI_BASE_URL=\nTEMPO_AI_MODEL=\nTEMPO_IMAP_USER=\n",
    );

    const config = await loadConfig({ configPath, envPath });

    expect(config.baseUrl).toBe("https://settings.test/v1");
    expect(config.model).toBe("settings-model");
    expect(config.imap.user).toBe("me@gmail.com");
  });

  it("reads real values from the env file", async () => {
    const { configPath, envPath } = await files(
      {},
      "TEMPO_AI_BASE_URL=https://env.test/v1\nTEMPO_AI_MODEL=env-model\n",
    );

    const config = await loadConfig({ configPath, envPath });

    expect(config.baseUrl).toBe("https://env.test/v1");
    expect(config.model).toBe("env-model");
  });
});
