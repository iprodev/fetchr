<script lang="ts">
    import env from "$lib/env";
    import { t } from "$lib/i18n/translations";

    import { ncConfig } from "$lib/notifycenter/state";

    import SectionHeading from "$components/misc/SectionHeading.svelte";

    $: ncHost = $ncConfig ? new URL($ncConfig.server).host : "";
</script>

<section id="general">
<SectionHeading
    title={$t("about.heading.general")}
    sectionId="general"
/>

fetchr's privacy policy is simple: we don't collect or store anything that identifies you.
what you do is solely your business, not ours or anyone else's.

these terms are applicable only when using the official fetchr instance.
in other cases, you may need to contact the instance hoster for accurate info.
</section>

<section id="local">
<SectionHeading
    title={$t("about.heading.local")}
    sectionId="local"
/>

tools that use on-device processing work offline, locally,
and never send any processed data anywhere.
they are explicitly marked as such whenever applicable.
</section>

<section id="saving">
<SectionHeading
    title={$t("about.heading.saving")}
    sectionId="saving"
/>

when using saving functionality, fetchr may need to proxy or remux/transcode files.
if that's the case, then a temporary tunnel is created for this purpose
and minimal required information about the media is stored for 90 seconds.

on an unmodified & official fetchr instance,
**all tunnel data is encrypted with a key that only the end user has access to**.

encrypted tunnel data may include:
- origin service's name.
- original URLs for media files.
- internal arguments needed to differentiate between types of processing.
- minimal file metadata (generated filename, title, author, creation year, copyright info).
- minimal information about the original request that may be used in case of an URL failure during the tunnelling process.

this data is irreversibly purged from server's RAM after 90 seconds.
no one has access to cached tunnel data, even instance owners,
as long as fetchr's source code is not modified.

media data from tunnels is never stored/cached anywhere.
everything is processed live, even during remuxing and transcoding.
fetchr tunnels function like an anonymous proxy.

if your device supports local processing,
then encrypted tunnel info includes way less info, because it's returned to client instead.

see the [related source code on github](https://github.com/iprodev/fetchr/tree/main/api/src/stream)
to learn more about how it works.
</section>

<section id="encryption">
<SectionHeading
    title={$t("about.heading.encryption")}
    sectionId="encryption"
/>

temporarily stored tunnel data is encrypted using the AES-256 standard.
decryption keys are only included in the access link and never logged/cached/stored anywhere.
only the end user has access to the link & encryption keys.
keys are generated uniquely for each requested tunnel.
</section>

{#if $ncConfig}
<section id="notifycenter">
<SectionHeading
    title={$t("about.heading.notifycenter")}
    sectionId="notifycenter"
/>

fetchr shows announcements, like news about features or a problem with a service,
from notifycenter, a notification service that we run ourselves at {ncHost}.

to know which announcements you've already seen or closed, fetchr keeps a random id
in your browser (it starts with "anon-"). it's made in your browser and never linked to who you are.
it's sent when fetchr asks for announcements, along with your language, fetchr's version,
your system (like "android" or "windows"), and whether fetchr is installed as an app.

if notifycenter counts visits, fetchr sends it:
- page views by their place in the app, like `/settings/privacy`. never full addresses or links you paste, and never with the random id.
- only the site you came from (like `https://example.com`), never the page.
- a few events, like your language, your theme, and installing fetchr as an app. these go with the random id, which notifycenter only uses to tell whether an announcement led to them.

if you let fetchr remember this device (with the banner at the bottom or in [privacy settings](/settings/privacy#remember)),
page views and events are sent with the random id as an anonymous visitor.
this way visits are counted per person and announcements can be meant for some people,
like everyone who uses the dark theme. if you turn it off, fetchr forgets the id and makes a new one.

nothing is sent if you turn analytics off in [privacy settings](/settings/privacy#analytics),
or if your browser asks sites not to track you (do not track or global privacy control).
fetchr doesn't use cookies for any of this.
</section>

<section id="push">
<SectionHeading
    title={$t("about.heading.push")}
    sectionId="push"
/>

push notifications are off until you turn them on.
when you do, your browser makes a subscription with its push service:
google's for chrome and most android browsers, apple's for safari, and mozilla's for firefox.
fetchr sends the subscription to notifycenter with the random id, your language,
fetchr's version, and your system. notifications reach you through that push service,
which can't read them because they're encrypted for your browser.

when you open a notification, fetchr tells notifycenter that it was opened.

turning notifications off in [settings](/settings/notifications) deletes the subscription
from notifycenter and from your browser.
</section>
{/if}

{#if env.PLAUSIBLE_ENABLED}
<section id="plausible">
<SectionHeading
    title={$t("about.heading.plausible")}
    sectionId="plausible"
/>

we use [plausible](https://plausible.io/) to get an approximate number
of active fetchr users, fully anonymously. no identifiable information about
you or your requests is ever stored. all data is anonymized and aggregated.
we self-host and manage the [plausible instance](https://{env.PLAUSIBLE_HOST}/) that fetchr uses.

plausible doesn't use cookies and is fully compliant with GDPR, CCPA, and PECR.

if you wish to opt out of anonymous analytics, you can do it in [privacy settings](/settings/privacy#analytics).
if you opt out, the plausible script will not be loaded at all.

[learn more about plausible's dedication to privacy](https://plausible.io/privacy-focused-web-analytics).
</section>
{/if}

<section id="cloudflare">
<SectionHeading
    title={$t("about.heading.cloudflare")}
    sectionId="cloudflare"
/>

we use cloudflare services for:
- ddos & abuse protection.
- bot protection (cloudflare turnstile).
- hosting & deploying the statically rendered web app (cloudflare workers).

all of these are required to provide the best experience for everyone.
cloudflare is the most private & reliable provider for all mentioned solutions that we know of.

cloudflare is fully compliant with GDPR and HIPAA.

[learn more about cloudflare's dedication to privacy](https://www.cloudflare.com/trust-hub/privacy-and-data-protection/).
</section>
