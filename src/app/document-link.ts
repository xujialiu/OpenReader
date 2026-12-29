import { Alert, Linking } from 'react-native';

/** Only complete addresses from the reading page can leave the app (ADR 0106). */
function externalAddress(href: string): boolean {
  // Do not let URL parsing silently repair a broken address, or let invisible
  // direction controls change the apparent order of the name in the alert.
  if (/[\s\p{Cc}\p{Bidi_Control}\\]/u.test(href)) return false;
  if (href.slice(0, 7).toLowerCase() === 'mailto:') {
    const recipients = href.slice(7).split('?')[0];
    return recipients.split(',').every(address => /^[^@/#]+@[^@/#]+$/.test(address));
  }
  if (!/^https?:\/\/[^/?#]/i.test(href)) return false;
  try {
    const url = new URL(href);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** One outstanding decision per visible page. Invalidate it when that page goes away. */
export function documentLinkPrompt(current: () => boolean): (href: string) => void {
  let pending = false;
  return href => {
    if (pending || !current() || !externalAddress(href)) return;
    pending = true;
    let answered = false;
    const dismiss = () => {
      if (answered) return false;
      answered = true;
      pending = false;
      return true;
    };
    Alert.alert('Open link?', href, [
      { text: 'Cancel', style: 'cancel', onPress: dismiss },
      {
        text: 'Open',
        onPress: async () => {
          if (!dismiss() || !current()) return;
          try {
            await Linking.openURL(href);
          } catch {
            // The native error can contain the full address.
            if (current()) Alert.alert('Could not open the link.');
          }
        },
      },
    ], { cancelable: true, onDismiss: dismiss });
  };
}
