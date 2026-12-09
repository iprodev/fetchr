<script lang="ts">
    import { onMount } from "svelte";

    import { t } from "$lib/i18n/translations";
    import { hapticSwitch } from "$lib/haptics";
    import { ncApi } from "$lib/notifycenter/state";
    import {
        checkPush,
        disablePush,
        enablePush,
        pushBusy,
        pushState,
    } from "$lib/notifycenter/push";

    import Toggle from "$components/misc/Toggle.svelte";

    $: enabled = $pushState === "on";
    $: switchable = $pushState === "on" || $pushState === "off";

    let failed = false;

    const toggle = async () => {
        hapticSwitch();
        failed = false;

        const want = !enabled;
        const state = want ? await enablePush() : await disablePush();
        failed = want && state === "off";
    };

    // ncApi is set once /notifycenter.json was read
    $: if ($ncApi) checkPush();

    onMount(() => {
        // allowed in the browser's site settings meanwhile
        const recheck = () => {
            if (document.visibilityState === "visible" && $ncApi) checkPush();
        };
        document.addEventListener("visibilitychange", recheck);
        return () => document.removeEventListener("visibilitychange", recheck);
    });
</script>

<div class="toggle-parent" id="push-toggle">
    {#if switchable}
        <button
            class="button toggle-container"
            role="switch"
            aria-checked={enabled}
            aria-describedby="push-description"
            disabled={$pushBusy}
            on:click={toggle}
        >
            <h4 class="toggle-title">{$t("settings.notifications.push.title")}</h4>
            <Toggle {enabled} />
        </button>
    {/if}

    <div class="subtext toggle-description" id="push-description">
        {#if $pushState === "ios-browser"}
            {$t("notification.push.ios.body")}
        {:else if $pushState === "denied"}
            {$t("notification.push.denied.body")}
        {:else if $pushState === "unsupported"}
            {$t("settings.notifications.push.unsupported")}
        {:else if $pushState === "unavailable"}
            {$t("settings.notifications.push.unavailable")}
        {:else}
            {$t("settings.notifications.push.description")}
        {/if}
    </div>

    {#if failed}
        <div class="subtext push-error" role="alert">
            {$t("settings.notifications.push.error")}
        </div>
    {/if}
</div>

<style>
    .toggle-parent {
        display: flex;
        flex-direction: column;
        gap: 8px;
        overflow: hidden;
    }

    .toggle-container {
        width: 100%;
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: var(--padding);
        justify-content: space-between;
        text-align: start;
        transform: none;
        padding: calc(var(--switcher-padding) * 2) 16px;
        border-radius: var(--border-radius);
        overflow: scroll;
        transition: box-shadow 0.1s, opacity 0.2s;
    }

    .toggle-container:active {
        box-shadow:
            var(--button-box-shadow),
            0 0 0 1.5px var(--button-stroke) inset;
    }

    .toggle-container[disabled] {
        opacity: 0.6;
    }

    .push-error {
        color: var(--medium-red);
    }
</style>
