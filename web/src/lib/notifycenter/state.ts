// state shared by the parts of the notifycenter integration

import { derived, writable } from "svelte/store";
import { browser } from "$app/environment";

import settings from "$lib/state/settings";
import { asksNotToTrack } from "$lib/notifycenter/stats-utils";

import type { NcApi, NcContext } from "$lib/notifycenter/api";
import type { NcConfig } from "$lib/notifycenter/config";

// /notifycenter.json: undefined until it was read, null when notifycenter is
// off on this instance (no file, or one that isn't valid)
export const ncConfig = writable<NcConfig | null | undefined>(undefined);

// the api, once /notifycenter.json was read and is valid. null: off
export const ncApi = writable<NcApi | null>(null);

// who and what this device is, for the inbox and push subscriptions
export const ncContext = writable<NcContext | null>(null);

// notifycenter counts visits for this app (its inbox answer says so)
export const ncServerAnalytics = writable(false);

// the inbox answered at least once, so ncServerAnalytics is known
export const ncLoaded = writable(false);

// the visitor asked browsers not to be tracked (do not track, gpc)
export const doNotTrack = browser && asksNotToTrack(
    navigator as Navigator & { globalPrivacyControl?: boolean, msDoNotTrack?: string },
    window as Window & { doNotTrack?: string },
);

// statistics go to notifycenter: it's set up and counts visits, and the
// visitor didn't turn statistics off here or ask not to be tracked
export const ncStatistics = derived(
    [ncApi, ncServerAnalytics, settings],
    ([$api, $analytics, $settings]) =>
        !!$api && $analytics && !doNotTrack && !$settings.privacy.disableAnalytics
);

// small things remembered in this browser (answers to the cards and banners)
export const remember = {
    get(key: string) {
        try {
            return localStorage.getItem("nc:" + key);
        } catch {
            return null;
        }
    },
    set(key: string, value: string) {
        try {
            localStorage.setItem("nc:" + key, value);
        } catch {
            // storage blocked: it's asked again next time
        }
    },
    remove(key: string) {
        try {
            localStorage.removeItem("nc:" + key);
        } catch {
            // nothing to do
        }
    },
};

// the visitor answered whether this device may be remembered (the banner at
// the bottom, or the switch in privacy settings)
export const consentAnswered = writable(browser && remember.get("consent") !== null);

export const answerConsent = (remembered: boolean) => {
    remember.set("consent", remembered ? "yes" : "no");
    consentAnswered.set(true);
};
