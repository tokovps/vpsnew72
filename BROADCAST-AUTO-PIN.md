# Broadcast Auto Pin

Manual broadcasts are pinned automatically in every recipient's private chat.
The feature works with text, photo, video, and document broadcasts while keeping
the existing Indonesian/English routing.

## Admin workflow

1. Open **Admin Panel → Broadcast**.
2. Send Indonesian text or media with an optional caption.
3. Review the Indonesian and English versions.
4. Press **Kirim & Sematkan**.
5. The bot sends the broadcast in the background and pins the delivered message
   in every user's private chat.

Auto pin is mandatory for manual broadcasts. The preview has no pin toggle, so
the Admin Panel stays compact. Previous broadcast pins are kept, allowing users
to browse multiple pinned broadcasts through Telegram's pinned-message banner.

## Safety behavior

- The bot stores the latest successfully pinned broadcast message ID per user for
  audit and backward compatibility.
- Manual broadcasts never call `unpinAllChatMessages`.
- The normal manual workflow does not remove previous pins.
- A failed pin does not turn a successful delivery into a failed broadcast.
- A failed pin for one user does not stop delivery to other users.
- Pin operations use `disable_notification: true`.
- Manual broadcasts remain persistent and are not scheduled for auto-deletion.
- The recipient loop runs through a detached background queue.
- Only one broadcast job runs at a time, preserving Bot API capacity for user
  callbacks, payments, and provisioning notifications.

## Broadcast report

The completion report includes:

- Indonesian recipients sent
- English recipients sent
- total message delivery failures
- successful pins
- failed pins

## Database fields

`User` stores:

- `lastBroadcastPinnedMessageId`
- `lastBroadcastPinnedAt`

`Broadcast` stores:

- `autoPin`
- `replacePreviousPin`
- `pinned`
- `pinFailed`
- `previousPinRemoved`
- `previousPinRemoveFailed`

The current manual-broadcast policy persists `autoPin: true` and
`replacePreviousPin: false`.
