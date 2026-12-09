<script lang="ts">
    import { t } from "$lib/i18n/translations";
    import { remember } from "$lib/notifycenter/state";
    import { enablePush, pushBusy, pushState } from "$lib/notifycenter/push";

    import NotifyCard from "$components/notifycenter/NotifyCard.svelte";

    import IconBellRinging from "@tabler/icons-svelte/IconBellRinging.svelte";
    import IconSquarePlus from "@tabler/icons-svelte/IconSquarePlus.svelte";
    import IconBellOff from "@tabler/icons-svelte/IconBellOff.svelte";

    export let onDone: () => void;

    // offered once: whatever the answer, the switch in settings is next
    const done = () => {
        remember.set("push-offered", "1");
        onDone();
    };

    let blocked = false;

    const turnOn = async () => {
        const state = await enablePush();
        if (state === "denied") {
            remember.set("push-offered", "1");
            blocked = true;
        } else {
            done();
        }
    };

    $: ios = $pushState === "ios-browser";

    $: title = blocked
        ? $t("notification.push.denied.title")
        : ios
        ? $t("notification.push.ios.title")
        : $t("notification.push.offer.title");

    $: body = blocked
        ? $t("notification.push.denied.body")
        : ios
        ? $t("notification.push.ios.body")
        : $t("notification.push.offer.body");

    $: actions = blocked || ios
        ? [{ label: $t("notification.push.ok"), main: true, run: done }]
        : [
            {
                label: $t("notification.push.offer.enable"),
                main: true,
                disabled: $pushBusy,
                run: turnOn,
            },
            { label: $t("notification.push.offer.later"), disabled: $pushBusy, run: done },
        ];
</script>

<NotifyCard
    id="push-offer"
    kind="toast"
    side="bottom"
    align="end"
    tone={blocked ? "warning" : "info"}
    icon={blocked ? IconBellOff : ios ? IconSquarePlus : IconBellRinging}
    {title}
    {actions}
    closable
    onClose={done}
>
    <div class="offer-text">{body}</div>
</NotifyCard>

<style>
    .offer-text {
        font-size: 13px;
        font-weight: 500;
        line-height: 1.5;
        color: var(--gray);
        white-space: pre-line;
    }
</style>
