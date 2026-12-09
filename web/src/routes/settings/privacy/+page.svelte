<script lang="ts">
    import env from "$lib/env";
    import settings from "$lib/state/settings";
    import { t } from "$lib/i18n/translations";
    import { doNotTrack, ncConfig, ncServerAnalytics } from "$lib/notifycenter/state";

    import OuterLink from "$components/misc/OuterLink.svelte";
    import SettingsToggle from "$components/buttons/SettingsToggle.svelte";
    import SettingsCategory from "$components/settings/SettingsCategory.svelte";

    // statistics go to plausible, notifycenter, or both
    $: analytics = env.PLAUSIBLE_ENABLED || !!$ncConfig;

    // remembering this device only matters when notifycenter counts visits
    $: remember = !!$ncConfig && $ncServerAnalytics && !doNotTrack;
</script>

<SettingsCategory sectionId="tunnel" title={$t("settings.privacy.tunnel")}>
    <SettingsToggle
        settingContext="save"
        settingId="alwaysProxy"
        title={$t("settings.privacy.tunnel.title")}
        description={$t("settings.privacy.tunnel.description")}
    />
</SettingsCategory>

{#if analytics}
    <SettingsCategory sectionId="analytics" title={$t("settings.privacy.analytics")}>
        <SettingsToggle
            settingContext="privacy"
            settingId="disableAnalytics"
            title={$t("settings.privacy.analytics.title")}
            description={$t("settings.privacy.analytics.description")}
        />
        {#if doNotTrack}
            <div class="subtext">{$t("settings.privacy.analytics.dnt")}</div>
        {/if}
        {#if env.PLAUSIBLE_ENABLED}
            <div class="subtext">{$t("settings.privacy.analytics.plausible")}</div>
            <div class="subtext learn-more-plausible">
                <OuterLink href="https://plausible.io/privacy-focused-web-analytics">
                    {$t("settings.privacy.analytics.learnmore")}
                </OuterLink>
            </div>
        {/if}
    </SettingsCategory>
{/if}

{#if remember}
    <SettingsCategory sectionId="remember" title={$t("settings.privacy.remember")}>
        <SettingsToggle
            settingContext="privacy"
            settingId="rememberDevice"
            title={$t("settings.privacy.remember.title")}
            description={$t("settings.privacy.remember.description")}
            disabled={$settings.privacy.disableAnalytics}
            disabledOpacity={$settings.privacy.disableAnalytics}
        />
    </SettingsCategory>
{/if}

<style>
    .learn-more-plausible {
        padding-top: 6px;
    }
</style>
