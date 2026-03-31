# core/serializers.py

from rest_framework import serializers
from django.contrib.auth import get_user_model
from .models import Trip, ItineraryItem, Expense, Message

User = get_user_model()


# ===============================
# USER
# ===============================
class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['id', 'username', 'email']


# ===============================
# TRIP
# ===============================
class TripSerializer(serializers.ModelSerializer):
    # Changed back to 'user'
    user = UserSerializer(read_only=True)
    members = UserSerializer(many=True, read_only=True)

    class Meta:
        model = Trip
        fields = '__all__'
        read_only_fields = ['user', 'created_at', 'updated_at']

# ===============================
# ITINERARY
# ===============================


class ItineraryItemSerializer(serializers.ModelSerializer):
    trip = serializers.PrimaryKeyRelatedField(queryset=Trip.objects.all())

    class Meta:
        model = ItineraryItem
        fields = '__all__'
        read_only_fields = ['created_at', 'updated_at']


# ===============================
# EXPENSE
# ===============================
class ExpenseSerializer(serializers.ModelSerializer):
    trip = serializers.PrimaryKeyRelatedField(queryset=Trip.objects.all())
    paid_by = UserSerializer(read_only=True)

    paid_by_id = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(),
        source='paid_by',
        write_only=True,
        required=False
    )

    class Meta:
        model = Expense
        fields = '__all__'
        read_only_fields = ['created_at', 'paid_by']

    def create(self, validated_data):
        request = self.context.get('request')

        # ✅ fallback: current user
        if 'paid_by' not in validated_data and request:
            validated_data['paid_by'] = request.user

        return super().create(validated_data)


# ===============================
# CHAT MESSAGE
# ===============================
class MessageSerializer(serializers.ModelSerializer):
    trip = serializers.PrimaryKeyRelatedField(queryset=Trip.objects.all())

    sender = UserSerializer(read_only=True)
    sender_name = serializers.CharField(
        source='sender.username', read_only=True)
    sender_id = serializers.IntegerField(source='sender.id', read_only=True)

    class Meta:
        model = Message
        fields = [
            'id',
            'trip',
            'sender',
            'sender_name',
            'sender_id',
            'message',
            'created_at',
        ]
        read_only_fields = [
            'created_at',
            'sender',
            'sender_name',
            'sender_id'
        ]
