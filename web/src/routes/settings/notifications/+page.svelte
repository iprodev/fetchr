<script lang="ts">
    import { t } from "$lib/i18n/translations";
    import { ncConfig } from "$lib/notifycenter/state";

    import PushToggle from "$components/notifycenter/PushToggle.svelte";
    import SettingsCategory from "$components/settings/SettingsCategory.svelte";
</script>

<SettingsCategory sectionId="push" title={$t("settings.notifications.push")}>
    {#if $ncConfig}
        <PushToggle />
    {:else if $ncConfig === null}
        <div class="subtext">{$t("settings.notifications.push.unavailable")}</div>
    {/if}
</SettingsCategory>
