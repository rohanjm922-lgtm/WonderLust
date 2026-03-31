from rest_framework.decorators import action
from rest_framework import viewsets
from django.conf import settings
from .models import Message
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
import asyncio
import logging
from io import BytesIO

import requests
from playwright.async_api import async_playwright

from django.contrib.auth import authenticate, get_user_model, login, logout as django_logout
from django.core.mail import send_mail
from django.db.models import Q
from django.http import HttpResponse
from django.shortcuts import get_object_or_404, render
from django.utils.decorators import method_decorator
from django.template.loader import render_to_string
from django.views.decorators.csrf import ensure_csrf_cookie
from django.contrib.auth.models import User

from openpyxl import Workbook
from rest_framework import permissions, status, viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.authtoken.models import Token
from rest_framework.authtoken.views import ObtainAuthToken
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from google import genai

# Updated models and serializers
from .models import Expense, ItineraryItem, Trip, TripShare, Message
from .serializers import (
    ExpenseSerializer,
    ItineraryItemSerializer,
    TripSerializer,
    MessageSerializer,
)

logger = logging.getLogger(__name__)

# -----------------------------
# Small helpers
# -----------------------------


def user_can_access_trip(user, trip):
    return trip.user == user or trip.members.filter(pk=user.pk).exists()


def user_can_edit_trip(user, trip):
    return user_can_access_trip(user, trip)


# -----------------------------
# HOME
# -----------------------------
@ensure_csrf_cookie
def home(request):
    return render(request, "index.html")


# -----------------------------
# PDF helper
# -----------------------------
async def _html_to_pdf_bytes_async(html_string):
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        page = await browser.new_page()
        await page.set_content(html_string, wait_until="networkidle")
        pdf_bytes = await page.pdf(format="A4", print_background=True)
        await browser.close()
        return pdf_bytes


def html_to_pdf_bytes(html_string):
    try:
        return asyncio.run(_html_to_pdf_bytes_async(html_string))
    except RuntimeError:
        loop = asyncio.new_event_loop()
        try:
            return loop.run_until_complete(_html_to_pdf_bytes_async(html_string))
        finally:
            loop.close()


# ===============================
# TRIP VIEWSET
# ===============================
class TripViewSet(viewsets.ModelViewSet):
    serializer_class = TripSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return Trip.objects.filter(
            Q(user=self.request.user) |
            Q(members=self.request.user)
        ).distinct()

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    @action(detail=True, methods=["get"])
    def export_pdf(self, request, pk=None):
        trip = self.get_object()
        itinerary = trip.itinerary_items.all().order_by("date", "time")
        expenses = trip.expenses.all().order_by("-created_at")

        html = render_to_string("trip_pdf.html", {
            "trip": trip,
            "itinerary": itinerary,
            "expenses": expenses,
        })

        pdf_bytes = html_to_pdf_bytes(html)

        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="trip_{trip.id}.pdf"'
        return response

    @action(detail=True, methods=["get"])
    def export_excel(self, request, pk=None):
        trip = self.get_object()

        wb = Workbook()
        ws1 = wb.active
        ws1.title = "Itinerary"

        ws1.append(["Day", "Date", "Time", "Title",
                   "Details", "Location", "Category"])
        for item in trip.itinerary_items.all().order_by("date", "time"):
            ws1.append([
                item.date.strftime("%Y-%m-%d") if item.date else "",
                item.time.strftime("%H:%M") if item.time else "",
                item.title or "",
                item.description or "",
                item.location or "",
                item.category or "",
            ])

        ws2 = wb.create_sheet(title="Expenses")
        ws2.append(["Date", "Title", "Category", "Amount", "Notes"])
        for exp in trip.expenses.all().order_by("-created_at"):
            ws2.append([
                exp.date.strftime("%Y-%m-%d") if exp.date else "",
                exp.title or "",
                exp.category or "",
                float(exp.amount or 0),
                exp.notes or "",
            ])

        output = BytesIO()
        wb.save(output)
        output.seek(0)

        response = HttpResponse(
            output.read(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        response["Content-Disposition"] = f'attachment; filename="trip_{trip.id}.xlsx"'
        return response

    # ===============================
    # HOTEL RECOMMENDATIONS
    # ===============================
    @action(detail=True, methods=["get"])
    def recommendations(self, request, pk=None):
        trip = self.get_object()

        if not trip.destination:
            return Response({"places": [], "error": "Trip has no destination."})

        API_KEY = getattr(settings, 'GEOAPIFY_API_KEY', None)

        if not API_KEY:
            return Response({"places": [], "error": "API Key is totally missing from Django settings!"})

        try:
            # 1. Get coordinates AND place_id for the destination
            geocode_url = "https://api.geoapify.com/v1/geocode/search"
            geocode_params = {
                "text": trip.destination,
                "apiKey": API_KEY,
                "limit": 1
            }
            geo_res = requests.get(geocode_url, params=geocode_params)
            geo_data = geo_res.json()

            if not geo_data.get("features"):
                error_msg = geo_data.get('message', 'Unknown Geoapify Error')
                return Response({
                    "places": [],
                    "error": f"Geoapify says: {error_msg} | Status Code: {geo_data.get('statusCode')}"
                })

            # Extract exact city bounds (place_id) and coordinates
            properties = geo_data["features"][0]["properties"]
            place_id = properties.get("place_id")
            city_lon = geo_data["features"][0]["geometry"]["coordinates"][0]
            city_lat = geo_data["features"][0]["geometry"]["coordinates"][1]

            # 2. Find hotels STRICTLY inside the boundaries of the searched city
            places_url = "https://api.geoapify.com/v2/places"

            # If place_id exists, it searches only inside the city borders.
            # If place_id is somehow missing, it safely falls back to a 15km circle.
            places_filter = f"place:{place_id}" if place_id else f"circle:{city_lon},{city_lat},15000"

            places_params = {
                "categories": "accommodation.hotel",
                "filter": places_filter,
                "limit": 15,
                "apiKey": API_KEY
            }

            places_res = requests.get(places_url, params=places_params)
            places_data = places_res.json()

            places = []
            for f in places_data.get("features", []):
                prop = f.get("properties", {})
                places.append({
                    "name": prop.get("name", "Unknown Hotel"),
                    "address": prop.get("formatted", "No address provided"),
                    "lat": prop.get("lat"),
                    "lon": prop.get("lon"),
                })

            return Response({"places": places})

        except Exception as e:
            return Response({"places": [], "error": f"Python Crash: {str(e)}"})

    # ===============================
    # INVITE USER
    # ===============================
    @action(detail=True, methods=["post"])
    def invite(self, request, pk=None):
        trip = self.get_object()
        email = request.data.get("email")

        if not email:
            return Response({"error": "Email required"}, status=400)

        try:
            user = User.objects.get(email=email)
        except User.DoesNotExist:
            return Response({"error": "User not found"}, status=404)

        trip.members.add(user)
        trip.save()

        return Response({"message": "User invited successfully"})

    # ===============================
    # SHARE
    # ===============================
    @action(detail=True, methods=["post"])
    def share(self, request, pk=None):
        trip = self.get_object()
        return Response({
            "share_url": f"http://127.0.0.1:8000/trip/{trip.id}/"
        })


# -----------------------------
# ITINERARY
# -----------------------------
class ItineraryItemViewSet(viewsets.ModelViewSet):
    serializer_class = ItineraryItemSerializer
    authentication_classes = [SessionAuthentication]
    permission_classes = [IsAuthenticated]
    queryset = ItineraryItem.objects.all()

    def get_queryset(self):
        user = self.request.user
        trip_id = self.request.query_params.get("trip")

        qs = ItineraryItem.objects.filter(
            Q(trip__user=user) | Q(trip__members=user)
        )

        if trip_id:
            qs = qs.filter(trip_id=trip_id)

        return qs.distinct().order_by("date", "time")

    def perform_create(self, serializer):
        trip_id = self.request.data.get("trip")

        if not trip_id:
            raise ValidationError({"trip": "Trip ID is required."})

        trip = get_object_or_404(Trip, id=trip_id)

        if not user_can_edit_trip(self.request.user, trip):
            raise PermissionDenied(
                "You don't have permission to add items to this trip.")

        serializer.save(trip=trip)


# -----------------------------
# EXPENSE
# -----------------------------
class ExpenseViewSet(viewsets.ModelViewSet):
    serializer_class = ExpenseSerializer
    authentication_classes = [SessionAuthentication]
    permission_classes = [IsAuthenticated]
    queryset = Expense.objects.all()

    def get_queryset(self):
        user = self.request.user
        trip_id = self.request.query_params.get("trip")

        qs = Expense.objects.filter(
            Q(trip__user=user) | Q(trip__members=user)
        )
        if trip_id:
            qs = qs.filter(trip_id=trip_id)

        return qs.distinct().order_by("-created_at")

    def perform_create(self, serializer):
        trip_id = self.request.data.get("trip")
        if not trip_id:
            raise ValidationError({"trip": "Trip ID is required."})

        trip = get_object_or_404(Trip, id=trip_id)

        if not user_can_edit_trip(self.request.user, trip):
            raise PermissionDenied(
                "You don't have permission to add expenses to this trip.")

        serializer.save(paid_by=self.request.user, trip=trip)


# ===============================
# CHAT VIEWSET
# ===============================
@api_view(['DELETE'])
@permission_classes([IsAuthenticated])
def delete_message(request, pk):
    try:
        msg = Message.objects.get(pk=pk)
        if msg.sender != request.user:
            return Response({"error": "Not allowed"}, status=403)

        msg.delete()
        return Response({"success": True})
    except Message.DoesNotExist:
        return Response({"error": "Message not found"}, status=404)


@api_view(['PATCH'])
@permission_classes([IsAuthenticated])
def edit_message(request, pk):
    try:
        msg = Message.objects.get(pk=pk)
        if msg.sender != request.user:
            return Response({"error": "Not allowed"}, status=403)

        msg.message = request.data.get("message", msg.message)
        msg.save()
        return Response({"success": True})
    except Message.DoesNotExist:
        return Response({"error": "Message not found"}, status=404)


class MessageViewSet(viewsets.ModelViewSet):
    serializer_class = MessageSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        trip_id = self.request.query_params.get("trip")
        return Message.objects.filter(trip_id=trip_id).order_by("created_at")

    def perform_create(self, serializer):
        serializer.save(sender=self.request.user)

    @action(detail=True, methods=["delete"], url_path="delete_message")
    def delete_message(self, request, pk=None):
        message = self.get_object()
        if message.sender != request.user:
            return Response({"error": "Not allowed"}, status=403)

        message.delete()
        return Response({"message": "Deleted"})

    @action(detail=True, methods=["patch"], url_path="edit_message")
    def edit_message(self, request, pk=None):
        message = self.get_object()
        if message.sender != request.user:
            return Response({"error": "Not allowed"}, status=403)

        new_text = request.data.get("message")
        if not new_text:
            return Response({"error": "Message required"}, status=400)

        message.message = new_text
        message.save()
        return Response({"message": "Updated"})

    @action(detail=False, methods=["post"])
    def clear(self, request):
        trip_id = request.data.get("trip")
        if not trip_id:
            return Response({"error": "Trip required"}, status=400)

        Message.objects.filter(
            trip_id=trip_id,
            sender=request.user
        ).delete()
        return Response({"message": "Chat cleared"})


# -----------------------------
# AUTH
# -----------------------------
class RegisterView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def post(self, request):
        username = (request.data.get("username") or "").strip()
        password = request.data.get("password")
        email = (request.data.get("email") or "").strip()

        if not username or not password:
            return Response({"error": "Username and password are required."}, status=status.HTTP_400_BAD_REQUEST)

        if User.objects.filter(username=username).exists():
            return Response({"error": "Username already taken."}, status=status.HTTP_400_BAD_REQUEST)

        if email and User.objects.filter(email=email).exists():
            return Response({"error": "Email already registered."}, status=status.HTTP_400_BAD_REQUEST)

        user = User.objects.create_user(
            username=username, password=password, email=email or "")
        login(request, user)

        return Response({
            "message": "User created successfully.",
            "user": {"username": user.username, "email": user.email, "id": user.id},
        }, status=status.HTTP_201_CREATED)


@method_decorator(ensure_csrf_cookie, name="dispatch")
class LoginView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def post(self, request, *args, **kwargs):
        username_input = (request.data.get("username") or "").strip()
        password = request.data.get("password")

        if not username_input or not password:
            return Response({"error": "Username and password are required."}, status=status.HTTP_400_BAD_REQUEST)

        login_username = username_input

        if "@" in username_input:
            try:
                user_obj = User.objects.get(email=username_input)
                login_username = user_obj.username
            except User.DoesNotExist:
                return Response({"error": "Invalid credentials."}, status=status.HTTP_401_UNAUTHORIZED)

        user = authenticate(
            request, username=login_username, password=password)

        if user is None:
            return Response({"error": "Invalid credentials."}, status=status.HTTP_401_UNAUTHORIZED)

        login(request, user)

        return Response({
            "username": user.username, "email": user.email, "id": user.id,
        }, status=status.HTTP_200_OK)


class LogoutView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    authentication_classes = [SessionAuthentication]

    def post(self, request):
        django_logout(request)
        return Response({"message": "Logged out successfully."}, status=status.HTTP_200_OK)


class CustomAuthToken(ObtainAuthToken):
    def post(self, request, *args, **kwargs):
        data = request.data.copy()
        username_input = (data.get("username") or "").strip()

        if username_input and "@" in username_input:
            try:
                user_obj = User.objects.get(email=username_input)
                data["username"] = user_obj.username
            except User.DoesNotExist:
                pass

        serializer = self.serializer_class(
            data=data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data["user"]

        token, _ = Token.objects.get_or_create(user=user)
        return Response({
            "token": token.key, "user_id": user.pk, "email": user.email,
        }, status=status.HTTP_200_OK)


# ===============================
# WHOAMI
# ===============================
@api_view(["GET"])
def whoami(request):
    if request.user.is_authenticated:
        return Response({
            "authenticated": True, "username": request.user.username, "email": request.user.email, "id": request.user.id
        })
    return Response({"authenticated": False})


# -----------------------------
# PUBLIC SHARE
# -----------------------------
@ensure_csrf_cookie
def public_trip_page(request, token):
    share = get_object_or_404(TripShare, token=token, is_active=True)
    if share.is_expired():
        return HttpResponse("Share link expired", status=410)
    return render(request, "public_trip.html", {"token": token})


class PublicTripView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def get(self, request, token):
        share = get_object_or_404(TripShare, token=token, is_active=True)
        if share.is_expired():
            return Response({"error": "expired"}, status=status.HTTP_410_GONE)

        trip = share.trip
        trip_data = TripSerializer(trip).data
        itinerary = ItineraryItemSerializer(
            trip.itinerary_items.all(), many=True).data
        expenses = ExpenseSerializer(trip.expenses.all(), many=True).data

        return Response({
            "trip": trip_data, "itinerary": itinerary, "expenses": expenses,
        }, status=status.HTTP_200_OK)


client = genai.Client(api_key=settings.GEMINI_API_KEY)


@api_view(["POST"])
def ai_chat(request):
    prompt = request.data.get("message", "")
    trip_id = request.data.get("trip")

    if not prompt:
        return Response({"error": "Message required"}, status=400)

    context = ""

    if trip_id:
        try:
            trip = Trip.objects.get(id=trip_id)
            itinerary = trip.itinerary_items.all()

            context += f"Trip: {trip.name}, Destination: {trip.destination}\n"
            context += "Itinerary:\n"

            for item in itinerary:
                context += f"- {item.title} on {item.date}\n"
        except:
            pass

    try:
        response = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=f"""
You are a smart travel assistant.

{context}

User: {prompt}
AI:
"""
        )

        return Response({"reply": response.text})

    except Exception as e:
        return Response({"error": str(e)}, status=500)
