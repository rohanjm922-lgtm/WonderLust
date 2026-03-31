import json
from channels.generic.websocket import AsyncWebsocketConsumer
from channels.db import database_sync_to_async
from django.contrib.auth.models import AnonymousUser

from .models import Message, Trip


class ChatConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        self.user = self.scope["user"]

        # ❌ Reject unauthenticated users
        if isinstance(self.user, AnonymousUser):
            await self.close()
            return

        self.trip_id = self.scope["url_route"]["kwargs"]["trip_id"]
        self.room_group_name = f"chat_{self.trip_id}"

        # ✅ Join group
        await self.channel_layer.group_add(
            self.room_group_name,
            self.channel_name
        )

        await self.accept()

    async def disconnect(self, close_code):
        # ✅ Leave group safely
        try:
            await self.channel_layer.group_discard(
                self.room_group_name,
                self.channel_name
            )
        except:
            pass

    async def receive(self, text_data):
        try:
            data = json.loads(text_data)
        except:
            return

        message_text = data.get("message")

        if not message_text:
            return

        # ✅ Save message in DB
        message = await self.save_message(message_text)

        # ✅ Broadcast to group
        await self.channel_layer.group_send(
            self.room_group_name,
            {
                "type": "chat_message",
                "message": message.message,
                "sender_id": message.sender.id,
                "sender_name": message.sender.username,
                "id": message.id,
            }
        )

    async def chat_message(self, event):
        # ✅ Send message to WebSocket
        await self.send(text_data=json.dumps({
            "type": "chat_message",
            "message": event["message"],
            "sender_id": event["sender_id"],
            "sender_name": event["sender_name"],
            "id": event["id"],
        }))

    @database_sync_to_async
    def save_message(self, message_text):
        try:
            trip = Trip.objects.get(id=self.trip_id)
        except Trip.DoesNotExist:
            return None

        return Message.objects.create(
            trip=trip,
            sender=self.user,
            message=message_text
        )
