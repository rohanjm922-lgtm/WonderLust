from django.urls import path, include
from .views import ai_chat
from rest_framework.routers import DefaultRouter

from .views import (
    home,
    TripViewSet,
    MessageViewSet,
    ItineraryItemViewSet,
    ExpenseViewSet,
    RegisterView,
    LoginView,
    LogoutView,
    whoami,
)

router = DefaultRouter()
router.register(r"trips", TripViewSet, basename="trip")
router.register(r"chat", MessageViewSet, basename="chat")
router.register(r"itinerary", ItineraryItemViewSet, basename="itinerary")
router.register(r"expenses", ExpenseViewSet, basename="expense")

urlpatterns = [
    path("", home, name="home"),
    path("api/", include(router.urls)),
    path("api/register/", RegisterView.as_view(), name="register"),
    path("api/login/", LoginView.as_view(), name="login"),
    path("api/logout/", LogoutView.as_view(), name="logout"),
    path("api/whoami/", whoami, name="whoami"),
    path("api/ai-chat/", ai_chat),
]
