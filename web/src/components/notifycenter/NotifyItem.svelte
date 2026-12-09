<script lang="ts">
    import { dismissItem, openItem, runAction } from "$lib/notifycenter/runtime";
    import type { NcItem } from "$lib/notifycenter/item";

    import { isUrgent, levelIcons } from "$components/notifycenter/levels";
    import NotifyCard from "$components/notifycenter/NotifyCard.svelte";
    import NotifyText from "$components/notifycenter/NotifyText.svelte";

    export let item: NcItem;

    $: position = item.appearance.position;
    $: side = (position.startsWith("bottom") ? "bottom" : "top") as "top" | "bottom";
    $: align = (
        item.display === "banner" ? "center"
        : position.endsWith("start") ? "start"
        : position.endsWith("center") ? "center"
        : "end"
    ) as "start" | "center" | "end";

    $: actions = item.actions.map((action, i) => ({
        label: action.label,
        run: () => runAction(item, i),
    }));
</script>

<NotifyCard
    id={item.id}
    kind={item.display === "banner" ? "banner" : "toast"}
    size={item.appearance.size}
    {align}
    {side}
    tone={item.level}
    icon={levelIcons[item.level]}
    title={item.title}
    dir={item.dir}
    lang={item.lang || undefined}
    image={item.image}
    href={item.url}
    onOpen={item.url ? () => openItem(item) : null}
    {actions}
    closable={item.dismissible}
    onClose={() => dismissItem(item)}
    urgent={isUrgent(item.level)}
>
    <NotifyText {item} />
</NotifyCard>
