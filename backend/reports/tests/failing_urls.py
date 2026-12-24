from django.urls import path

from backend_solvro_feedback.urls import *
from backend_solvro_feedback.urls import urlpatterns as real


def fails(request):
    raise RuntimeError


urlpatterns = [path("fails/", fails), *real]
