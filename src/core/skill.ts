import { Crypto, Effect, Schema } from "effect";

import { sha256 } from "./crypto.ts";
import { readOptionalText } from "./library.ts";
import { SKILL_MARKDOWN } from "./templates.ts";
import { Workspace, foldersWith } from "./workspace.ts";

/** Where Claude Code and Codex look for a workspace's Agent Skills. */
export const SKILL_FOLDERS = [".agents/skills", ".claude/skills"] as const;

/** The workspace's copies of the cutfac skill, one per agent. */
export const SKILL_PATHS = SKILL_FOLDERS.map((folder) => `${folder}/cutfac/SKILL.md`);

/** The skill this build ships, and every version an earlier build may have installed. */
export interface BundledSkill {
  readonly markdown: string;
  /** SHA-256 of each shipped SKILL.md. A copy that matches one was never edited. */
  readonly shipped: ReadonlySet<string>;
}

/**
 * Add the new hash here whenever skills/cutfac/SKILL.md changes; a test fails until you
 * do. Without it, workspaces holding the version before would keep it as if it had been edited.
 */
export const BUNDLED_SKILL: BundledSkill = {
  markdown: SKILL_MARKDOWN,
  shipped: new Set([
    "097c90cebf2587f9b39ac40946171da182b54f6b6873798843ed8ec1225edc6e",
    "9d406af347e451718f22b716ff913d8d016d038a906cb345d21b2f54bcef3deb",
    "e8ada9606be8bc7e9a74513b7a952082c0c1c59e7394adbd2e53710685495836",
    "132020b1f05733ef195db9dcd4fe7c525b437a020f6ad00b29eba14bb711cbf4",
    "27360e287930d6ef3d3eb8bb1aefae48c1c697ff09294928f0db042387bf7d2e",
    "ef0501e47ff81d1b383734236ed0615965469e192272a39f4f56a82cb939e04b",
    "51d287154a2e5cbec9750f7dd30c796ecf2a548d43cd6bf1be3f0e3b5e0736b7",
    "8254064c75f3fe5074d23a78e0d1d6673f99c1062ebbbb18671db9933e2e8c58",
    "0fa4776b40b7406bf65c16020bc00dfcc4d3d8268b9057569236b724bba9d7e3",
    "1cd48e116658fed5f5b25003473624c6f1547a78481fd55af078e18ab2c5b775",
    "c317fe8f814c97613f45bb61a5dd98b25dd6ef85255d378ef19713acb93d1d7e",
    "03dc511d76e195c7078e92e8880f043234fb1cbfbb9e655d9364d33fedd25727",
    "fab66f849167911e3cf99803fc635fd54d7ff9ffbed327c72487c3479c677626",
    "1fc9a73ad42d047fdcaa2b154f4290147caf08b28067e79726ae0c419d4a1c70",
    "5461ec17badf4a522af2969313a88a8c218c9cd765a5c86bfb9deb81ab4f400d",
    "86c8ce1bc8dd07dd2d554e762b1a5f95ca435b50240c105eb04fcf915a1b246a",
    "3551f566440a1f2331ab9f93ba46219634c24139f79fc0de03efda64ce6f07fa",
    "b9e13649e8cb4ee6a345bcf97c17ab602b058ae203b5800fd60dcfa07d3b98f0",
    "f002b87b5b209d35de0d8d338f68dbb824dd430e53f03a7f7ea70b054efda8a4",
    "adb83db1c490598ab2487c79767ce6258bbadacdaaa22bf72063f3a100147a6a",
    "5eff001b33097e031fa699ad332a2fa01be91e023271ef5143844afa235e2178",
    "4c8bf750bb30a835802666cef8cf0353b5a0a345ef02f7bb0ec500523cc8bf78",
    "637545b0a71f9ad9a8687bdb7c69315331ec5657cf8a357cae3d6b120701ef8c",
    "3a4582b48c0e3d488c1b5e4dfe0a7d099262c4b5c7243f5e367cf48da4c4a51d",
    "4438bd0df4607db73e318eebed97276d1a0ae4210c7963b6fa648c046937d91f",
    "53e1bf06959cf3c266cf4f25b5df3dbfbf9b48eb1a72bc671cfe434051a09286",
    "cd66ff96ada41d9afa5321896ea7eda41381f9d9bb3f89bce2cad594d53c371b",
    "5c84746106c5fcc0eb5f1b283bbbdff0808cf98ebb34b6dbad44b9dcb68844c8",
    "58757476bb9c4a55c77b993dea359a8f808d3a1528a0bae90aed3fb64ab0029f",
    "0b4af24e38d746236e4c37e3d6b5f41a6d85f104d9b780862ca062dd5eef82ba",
    "fa81b964f6a001dd4b8f7e283548a5a1ea78c2101899ab36c65dead644d97b78",
    "a4b602e24c4895c8353d69b99cdc51e3a92f052c0e168a8394029f723890caa6",
    "5b954933a0e67d960beea321e6e7b1b6b8900fe893e6f1b4f60e4b143b62596f",
    "937a18b34d476c6bcb840a6391931db13cc861e7ac80d75731eb85d14571f36e",
    "45c45471ff458835b30a12d0b98f252b3672709276746d7c3bc26e811e646958",
    "04aa7ca3c442c9dc07fccbb0c8e169a52e44c8424e9326faad61713027aec88b",
    "eddfd563990eaa4e5f0d2ac3e7698545924a127db5581ac751ce17bfe0832350",
    "ec3b7d251db3f33988ba5069466b6ce25da8c6d8786dae80ace2461f78294bde",
    "074a4e3996d8988b3c4933100e0f0be9c8fc4937d71bebb105402dc0f38ce6ed",
    "c8af044862d543e082a6a75c846131fc1a84d9d7b86a66f8be409e9352552373",
    "4471800369a9df7ab9b15b3438f5cf2a75d637f3b0eaad47b6d9bb9bbccbe195",
    "41a5b399fbdd4b4dce46c2373c444fce40fa4066a19924a0a9166fe2752a511e",
    "939d54cf06d716cecf44b6fa6b3358125791e74cb12953cacdf6ea02649c13ea",
    "75e2da85d92582cd422da2ba79311a2f9ca06770164a5faf434c8629a41b33c8",
    "a3e1db27316cb22588602207dc0240553a7bfc9367e78cbceb7c69d4cac2eab1",
    "ab4a389a02f59191c2f76936f2d0fa4885a68715fcf3001c127c4633637445a6",
    "6118cc17e7ac581c8ea2fdd09987af089eaa6860ff56a064dee080a06d74d000",
    "d41155d47d2076dc4eb5a615d4cad7f50d5f3e094a67787b449ebe4d8bdcfb16",
    "e794a5db8e9f12c8100575b57b5b43e7b529785ddb7bab2a7ab82f9c292081a4",
    "752f268cf51b27a60d67823e7c09a9248b0a8f817fcd7cca56130ee8f5470194",
    "08a6a326413314441351a018e139c283d72adb2db25e2602f52f0af65461de50",
    "6edae5dd15c8c2707999fbf86cdf17df85b2b67eb21824dae5c4cefdbe4dd688",
    "d428438399a4125931aab3a4f1370c51fb57cdcae1208e4d89ad51e5272895e8",
    "7b083e7938547ac7f15a164ea06ca27bcbfb55e4a65e4f2784a1d1b7beadb478",
    "9a3a8d7eb87f9e0f10e0174aea0a4e14da64c5e11b5e666f840be95ef8326011",
    "bd7a6fca997b9cd884bb1e587baacb6bbb9672b29d8449cf7f7803393b0ca886",
    "4fb0d2019e8b537b057de9f1ece4d7f56057dd8b6e3815db3ad4d105f9f977d2",
    "e6fbb5cd54230564dddede547595e7b12299871e15d7fd4827817187f308f607",
    "cb81030de80fb1047db8f000c9fb890ea098b89d8473323f2b3424326c874f62",
    "89a208d9c109809cb021acd02ea6c111f3a3d9fe31586b69d41820975fea7c3c",
    "4c89ff0e930286a441c85c587eca77d33f166b09e68d16973fb843fc5c4af320",
    "24bb1d9da7932331d2b2562a2f3294d23a8f827ecaa6b9cea62f23c7e9d5a816",
    "2ef14b7057ead10eb7df2587e8ca885d213fd54c800fa67ca11e302b96835625",
    "2741d72f463144d8ac3679c12ce49451a2268aa60c8f041e1e537f92e3f6ce57",
  ]),
};

/** Outdated: an earlier shipped version. Edited: anything else, which only a person may replace. */
export const SkillState = Schema.Literals(["missing", "current", "outdated", "edited"]);

export type SkillState = typeof SkillState.Type;

export interface SkillCopy {
  readonly path: string;
  readonly state: SkillState;
}

/** The copies `syncSkill` writes. */
export const isStale = (copy: SkillCopy) => copy.state === "missing" || copy.state === "outdated";

const stateOf = Effect.fnUntraced(function* (
  text: string | undefined,
  skill: BundledSkill,
): Effect.fn.Return<SkillState, never, Crypto.Crypto> {
  if (text === undefined) return "missing";

  if (text === skill.markdown) return "current";

  return skill.shipped.has(yield* sha256(text)) ? "outdated" : "edited";
});

/** Each copy of the skill and how it compares with the bundled one. */
export const skillCopies = Effect.fn("skill.skillCopies")(function* (
  skill: BundledSkill = BUNDLED_SKILL,
) {
  return yield* Effect.forEach(SKILL_PATHS, (path) =>
    Effect.gen(function* () {
      const text = yield* readOptionalText(path);

      return { path, state: yield* stateOf(text, skill) } satisfies SkillCopy;
    }),
  );
});

/**
 * Install missing copies and replace outdated ones, so a workspace made by an earlier version gets
 * the current skill without anyone running a command. Edited copies are left as they are. Returns
 * each copy's state before the sync.
 */
export const syncSkill = Effect.fn("skill.syncSkill")(function* (
  skill: BundledSkill = BUNDLED_SKILL,
) {
  const ws = yield* Workspace;
  const copies = yield* skillCopies(skill);

  yield* Effect.forEach(copies.filter(isStale), (copy) => ws.writeText(copy.path, skill.markdown), {
    discard: true,
  });

  return copies;
});

const SKILL_FILE = "SKILL.md";

/** The names of the skills in each skill folder, in `SKILL_FOLDERS` order. */
const skillsByFolder = Effect.forEach(SKILL_FOLDERS, (folder) => foldersWith(folder, SKILL_FILE));

/** Every skill installed in the workspace, in either folder, sorted by name. */
export const installedSkills = Effect.fn("skill.installedSkills")(function* () {
  const folders = yield* skillsByFolder;

  return [...new Set(folders.flat())].toSorted((a, b) => a.localeCompare(b));
});

/**
 * Copy each skill that is not in `known` to every skill folder missing it, from the first folder
 * that has it, so Claude Code and Codex both find a skill an agent installed where it could
 * write. A copy that fails is logged and skipped. Returns the names copied.
 */
export const mirrorSkills = Effect.fn("skill.mirrorSkills")(function* (
  known: ReadonlyArray<string>,
) {
  const ws = yield* Workspace;
  const byFolder = yield* skillsByFolder;
  const folders = SKILL_FOLDERS.map((folder, index) => ({ folder, names: byFolder[index] ?? [] }));
  const skip = new Set(known);

  const copies = [...new Set(byFolder.flat())]
    .filter((name) => !skip.has(name))
    .flatMap((name) => {
      const source = folders.find((entry) => entry.names.includes(name));

      if (source === undefined) return [];

      return folders.flatMap((entry) =>
        entry.names.includes(name)
          ? []
          : [{ name, from: `${source.folder}/${name}`, to: `${entry.folder}/${name}` }],
      );
    });

  const copied = yield* Effect.forEach(copies, ({ name, from, to }) =>
    ws.copyTree(from, to).pipe(
      Effect.as([name]),
      Effect.catch((error) => Effect.as(Effect.logWarning(error.message), [])),
    ),
  );

  return copied.flat();
});

/** What the agent should do about copies that are not current. Agent-facing, so in English. */
export function skillNotices(copies: ReadonlyArray<SkillCopy>): string[] {
  return copies.flatMap(({ path, state }) => {
    switch (state) {
      case "current":
        return [];
      case "edited":
        return [
          `${path} differs from the cutfac skill this version of Cutfac ships, ` +
            "so it was left as it is. Call get_skill, tell the user what is new, and with their " +
            "consent merge it into that file, keeping their own changes.",
        ];
      default:
        return [`${path} is ${state}. Call get_skill and write its markdown to that path.`];
    }
  });
}
