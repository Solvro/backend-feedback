"""The parts of the OpenAPI description that serializers cannot express."""

from . import limits


def describe_parts(result, generator, request, public):
    """One JSON part, plus one file part for each entry of `pictures`."""
    schemas = result.get("components", {}).get("schemas", {})
    if form := schemas.get("ReportForm"):
        form["additionalProperties"] = {
            "type": "string",
            "format": "binary",
            "description": "PNG or JPEG, named as in `pictures[].part`. "
            f"At most {limits.MAX_PICTURE_BYTES} bytes each, "
            f"{limits.MAX_PICTURES_BYTES} together and "
            f"{limits.MAX_REQUEST_BYTES} for the whole request.",
        }
    for name, most in (("pictures", limits.MAX_PICTURES), ("spots", limits.MAX_SPOTS)):
        properties = schemas.get("ReportInput", {}).get("properties", {})
        if name in properties:
            properties[name]["maxItems"] = most
    return result
