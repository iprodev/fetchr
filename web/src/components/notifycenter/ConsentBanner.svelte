<script lang="ts">
    import { t } from "$lib/i18n/translations";
    import { updateSetting } from "$lib/state/settings";
    import { answerConsent } from "$lib/notifycenter/state";

    import NotifyCard from "$components/notifycenter/NotifyCard.svelte";

    import IconChartBar from "@tabler/icons-svelte/IconChartBar.svelte";

    // the answer goes to the settings, and app.ts takes it from there
    const answer = (remembered: boolean) => {
        answerConsent(remembered);
        updateSetting({ privacy: { rememberDevice: remembered } });
    };

    $: actions = [
        { label: $t("notification.consent.allow"), main: true, run: () => answer(true) },
        { label: $t("notification.consent.deny"), run: () => answer(false) },
    ];
</script>

<NotifyCard
    id="consent"
    kind="banner"
    size="medium"
    side="bottom"
    icon={IconChartBar}
    title={$t("notification.consent.title")}
    {actions}
>
    <div class="consent-text">
        {$t("notification.consent.body")}
        <a href="/about/privacy#notifycenter">{$t("notification.consent.learnmore")}</a>
    </div>
</NotifyCard>

<style>
    .consent-text {
        font-size: 13px;
        font-weight: 500;
        line-height: 1.5;
        color: var(--gray);
    }

    .consent-text a {
        color: var(--blue);
        text-decoration: underline;
        text-underline-offset: 2px;
    }
</style>
