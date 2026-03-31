from django.db import models
from django.utils import timezone
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
import uuid

User = get_user_model()


# ---------------- TRIP ----------------
class Trip(models.Model):
    name = models.CharField(max_length=200)
    destination = models.CharField(max_length=200)
    start_date = models.DateField()
    end_date = models.DateField()

    budget = models.DecimalField(
        max_digits=10, decimal_places=2, null=True, blank=True)
    description = models.TextField(blank=True)

    user = models.ForeignKey(
        User, on_delete=models.CASCADE, related_name='trips_created')
    members = models.ManyToManyField(
        User, related_name='trips_joined', blank=True)

    latitude = models.DecimalField(
        max_digits=9, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(
        max_digits=9, decimal_places=6, null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def clean(self):
        if self.start_date > self.end_date:
            raise ValidationError("Start date cannot be after end date")

    def __str__(self):
        return self.name


# ---------------- ITINERARY ----------------
class ItineraryItem(models.Model):
    CATEGORY_CHOICES = [
        ('flight', 'Flight'),
        ('hotel', 'Hotel'),
        ('activity', 'Activity'),
        ('transport', 'Transport'),
        ('food', 'Food'),
        ('other', 'Other'),
    ]

    trip = models.ForeignKey(
        Trip, on_delete=models.CASCADE, related_name='itinerary_items')
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)

    date = models.DateField()
    time = models.TimeField(null=True, blank=True)

    location = models.CharField(max_length=200, blank=True)
    category = models.CharField(
        max_length=20, choices=CATEGORY_CHOICES, default='activity')
    cost = models.DecimalField(
        max_digits=10, decimal_places=2, null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['date', 'time']

    def __str__(self):
        return f"{self.title} - {self.date}"


# ---------------- EXPENSE ----------------
class Expense(models.Model):
    CATEGORY_CHOICES = [
        ('accommodation', 'Accommodation'),
        ('transportation', 'Transportation'),
        ('food', 'Food'),
        ('activities', 'Activities'),
        ('shopping', 'Shopping'),
        ('other', 'Other'),
    ]

    trip = models.ForeignKey(
        Trip, on_delete=models.CASCADE, related_name='expenses')
    title = models.CharField(max_length=200)
    amount = models.DecimalField(max_digits=10, decimal_places=2)

    category = models.CharField(
        max_length=20, choices=CATEGORY_CHOICES, default='other')
    date = models.DateField()

    paid_by = models.ForeignKey(
        User, on_delete=models.CASCADE, related_name='expenses_paid')
    split_between = models.ManyToManyField(
        User, related_name='expenses_shared', blank=True)

    notes = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-date']

    def split_amount(self):
        users_count = self.split_between.count()
        return self.amount / users_count if users_count else 0

    def __str__(self):
        return f"{self.title} - ₹{self.amount}"


# ---------------- CHAT ----------------
class ChatMessage(models.Model):
    trip = models.ForeignKey(
        Trip, on_delete=models.CASCADE, related_name='chat_messages')
    sender = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    message = models.TextField()

    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at']

    def __str__(self):
        return f"{self.sender} : {self.message[:30]}"


class Message(models.Model):
    trip = models.ForeignKey(Trip, on_delete=models.CASCADE)
    sender = models.ForeignKey(User, on_delete=models.CASCADE)
    message = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)


# ---------------- SHARE ----------------
class TripShare(models.Model):
    trip = models.OneToOneField(
        Trip, on_delete=models.CASCADE, related_name='share')
    token = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)

    is_active = models.BooleanField(default=True)
    password = models.CharField(max_length=128, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(null=True, blank=True)

    def is_expired(self):
        return self.expires_at and timezone.now() > self.expires_at

    def __str__(self):
        return f"Share link for {self.trip.name}"
