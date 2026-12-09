// what notifycenter is told about this device, so announcements can be aimed
// at it: the system as a tag (ios, android, windows, macos, linux, chromeos),
// "installed" when fetchr runs from the home screen, and a random id.

export const systems = ["ios", "android", "windows", "macos", "linux", "chromeos"] as const;
export type System = typeof systems[number];

export type DeviceInfo = {
    userAgent: string;
    // navigator.userAgentData.platform where the browser has it
    platform?: string;
    maxTouchPoints?: number;
    // display-mode: standalone
    standalone?: boolean;
};

export const systemOf = (info: DeviceInfo): System | null => {
    const ua = info.userAgent.toLowerCase();
    const platform = (info.platform ?? "").toLowerCase();

    if (ua.includes("android") || platform === "android") {
        return "android";
    }
    if (/iphone|ipad|ipod/.test(ua) || platform === "ios") {
        return "ios";
    }
    if (ua.includes("cros") || platform.replace(/\s/g, "") === "chromeos") {
        return "chromeos";
    }
    if (ua.includes("macintosh") || ua.includes("mac os x") || platform === "macos") {
        // an ipad says it's a mac, but a mac has no touch screen
        return (info.maxTouchPoints ?? 0) > 1 ? "ios" : "macos";
    }
    if (ua.includes("windows") || platform === "windows") {
        return "windows";
    }
    if (ua.includes("linux") || platform === "linux") {
        return "linux";
    }

    return null;
};

export const deviceTags = (info: DeviceInfo): string[] => {
    const tags: string[] = [];
    const system = systemOf(info);

    if (system) tags.push(system);
    if (info.standalone) tags.push("installed");

    return tags;
};

export const currentDeviceInfo = (): DeviceInfo => {
    const nav = navigator as Navigator & {
        userAgentData?: { platform?: string },
    };

    return {
        userAgent: nav.userAgent,
        platform: nav.userAgentData?.platform,
        maxTouchPoints: nav.maxTouchPoints,
        standalone: window.matchMedia("(display-mode: standalone)").matches
            || (nav as Navigator & { standalone?: boolean }).standalone === true,
    };
};

// a random id for this browser, never anything about the person:
// "anon-" and 32 hex characters, kept in localStorage
const DEVICE_KEY = "nc:device";
const deviceIdPattern = /^anon-[0-9a-f]{32}$/;

let memoryId: string | undefined;

export const newDeviceId = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return "anon-" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
};

const storage = () => {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
};

export const deviceId = (): string => {
    const store = storage();
    const saved = store?.getItem(DEVICE_KEY);

    if (saved && deviceIdPattern.test(saved)) {
        return saved;
    }

    const id = memoryId ?? newDeviceId();
    memoryId = id;

    try {
        store?.setItem(DEVICE_KEY, id);
    } catch {
        // storage is full or blocked: the id lasts until the page closes
    }

    return id;
};

// a new id, so nothing counted under the old one is linked to this browser
// anymore (when someone takes back their consent)
export const resetDeviceId = (): string => {
    memoryId = undefined;
    try {
        storage()?.removeItem(DEVICE_KEY);
    } catch {
        // nothing to remove
    }
    return deviceId();
};
