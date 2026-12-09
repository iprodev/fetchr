import type { FetchrSettingsV6 } from "$lib/types/settings/v6";

export type FetchrSettingsV7 = Omit<FetchrSettingsV6, 'schemaVersion' | 'privacy'> & {
    schemaVersion: 7,
    privacy: FetchrSettingsV6['privacy'] & {
        // the visitor agreed that statistics count this device by its random
        // id across visits (notifycenter), so announcements can be aimed
        rememberDevice: boolean,
    },
};
