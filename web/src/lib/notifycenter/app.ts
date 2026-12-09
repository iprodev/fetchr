// starts notifycenter in fetchr: announcements, statistics and keeping the
// push subscription in step. the layout calls initNotifyCenter once and
// trackPage after each navigation; nothing happens when notifycenter isn't
// set up on this instance.

import { get } from "svelte/store";

import locale from "$lib/i18n/locale";
import settings from "$lib/state/settings";
import currentTheme from "$lib/state/theme";

import { syncPush } from "$lib/notifycenter/push";
import { pagePath } from "$lib/notifycenter/stats-utils";
import { flushStats, pageview, track } from "$lib/notifycenter/stats";
import { setUser, startNotifyCenter } from "$lib/notifycenter/runtime";
import { currentDeviceInfo, resetDeviceId } from "$lib/notifycenter/device";
import { answerConsent, ncApi, ncContext, remember } from "$lib/notifycenter/state";

let started = false;

// "install" { kind: "pwa" }, once per browser: when it's installed, or the
// first time it runs installed (it may have been installed before this existed)
const countInstall = () => {
    if (remember.get("installed")) return;
    remember.set("installed", "1");
    track("install", { kind: "pwa" });
};

export const initNotifyCenter = async () => {
    if (started) return;
    started = true;

    await startNotifyCenter(locale);
    if (!get(ncApi)) return;

    // which language and look people use, and what a notification changed.
    // the name is the event and the details are its properties, so
    // notifycenter's statistics break "language" down by "lang"
    locale.subscribe(lang => track("language", { lang }));
    currentTheme.subscribe(theme => track("appearance", { theme }));

    window.addEventListener("appinstalled", countInstall);
    if (currentDeviceInfo().standalone) countInstall();

    // the switch in privacy settings answers the banner too. taking back
    // consent: from now on this browser is someone new
    let remembered = get(settings).privacy.rememberDevice;
    settings.subscribe($settings => {
        const now = $settings.privacy.rememberDevice;
        if (now === remembered) return;

        answerConsent(now);
        if (!now) setUser(resetDeviceId());
        remembered = now;
    });

    // a new language, version or device id: tell notifycenter's copy of the
    // push subscription
    ncContext.subscribe(context => {
        if (context) syncPush().catch(() => {});
    });

    window.addEventListener("pagehide", flushStats);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushStats();
    });
};

export const trackPage = (routeId: string | null, params: Record<string, string>) => {
    pageview(pagePath(routeId, params));
};
