import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const storage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("window", {
  localStorage: storage,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
});

let useUI: (typeof import("./ui"))["useUI"];

beforeAll(async () => {
  ({ useUI } = await import("./ui"));
});

describe("study defaults", () => {
  beforeEach(() => {
    useUI.setState({ study: null });
  });

  it("opens in section order by default", () => {
    useUI.getState().openStudy("set_1");
    expect(useUI.getState().study).toMatchObject({
      setId: "set_1",
      mode: "flip",
      sectionId: null,
      direction: "question-first",
      shuffle: false,
      quizChoices: "set",
    });
  });

  it("keeps a shuffle choice only while its session is open", () => {
    useUI.getState().openStudy("set_1");
    useUI.getState().setStudyShuffle(true);
    useUI.getState().openStudy("set_2", "quiz", "section_1");
    expect(useUI.getState().study).toMatchObject({
      setId: "set_2",
      mode: "quiz",
      sectionId: "section_1",
      shuffle: true,
      quizChoices: "set",
    });

    useUI.getState().closeStudy();
    useUI.getState().openStudy("set_3");
    expect(useUI.getState().study?.shuffle).toBe(false);
    expect(useUI.getState().study?.quizChoices).toBe("set");
  });

  it("keeps an answer-source choice while the quiz session is open", () => {
    useUI.getState().openStudy("set_1", "quiz");
    useUI.getState().setStudyQuizChoices("topic");
    expect(useUI.getState().study?.quizChoices).toBe("topic");

    useUI.getState().closeStudy();
    useUI.getState().openStudy("set_2", "quiz");
    expect(useUI.getState().study?.quizChoices).toBe("set");
  });
});

describe("sidebar navigation", () => {
  it("hides and restores a view", () => {
    useUI.getState().resetNavigation();
    expect(useUI.getState().railHidden).toEqual([]);
    useUI.getState().toggleRailView("tasks");
    expect(useUI.getState().railHidden).toEqual(["tasks"]);
    useUI.getState().toggleRailView("tasks");
    expect(useUI.getState().railHidden).toEqual([]);
  });
});
