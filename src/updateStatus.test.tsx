import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { currentUpdate, UpdatePreference, updateHeading } from "./components/UpdateStatus";
import type { UpdateStatus } from "./desktop";
import { I18nProvider, LOCALES, translate } from "./i18n";

const initial: UpdateStatus = { state: "idle", revision: 1, autoCheck: true, configured: true, currentVersion:"0.5.0" };
afterEach(() => vi.unstubAllGlobals());

describe("desktop update notifications", () => {
  it("keeps progress or preferences when a slower reply arrives", () => {
    const progress: UpdateStatus = { ...initial, state:"downloading", revision: 4, progress: 6 };
    const disabled = { ...progress, revision: 5, autoCheck: false };
    expect(currentUpdate(null, initial)).toBe(initial);
    expect(currentUpdate(progress, initial)).toBe(progress);
    expect(currentUpdate(progress, disabled)).toBe(disabled);
    expect(currentUpdate(disabled, progress)).toBe(disabled);
  });

  it("describes assembly separately in every supported language", () => {
    const download = updateHeading({ ...initial, state: "downloading", phase:"download" });
    const assemble = updateHeading({ ...initial, state: "downloading", phase:"assemble" });
    for (const language of LOCALES) {
      expect(translate(language, download)).not.toEqual(translate(language, assemble));
      if (language !== "ko") expect(translate(language, assemble)).not.toEqual(assemble);
    }
  });

  it("renders the device preference without triggering an update on mount", () => {
    const setAutoUpdateCheck = vi.fn(), toggle = vi.fn(), act = vi.fn();
    const render = (status:UpdateStatus) => renderToStaticMarkup(<I18nProvider>
      <UpdatePreference {...{status,toggle,act,busy:false,error:""}}/>
    </I18nProvider>);
    expect(render(initial)).toBe("");
    vi.stubGlobal("window", { voicesubsepDesktop:{setAutoUpdateCheck} });
    expect(render({...initial,configured:false})).toBe("");
    expect(render(initial)).toContain('checked=""');
    expect(render(initial)).toContain("새 버전 자동 확인");
    const failed = render({...initial,autoCheck:false,preferenceError:true});
    expect(failed).not.toContain("checked=");
    expect(failed).toContain('role="alert"');
    expect(setAutoUpdateCheck).not.toHaveBeenCalled();
    expect(toggle).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
  });
});
