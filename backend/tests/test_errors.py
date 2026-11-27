from app.main import app


def test_a_crash_is_json_with_cors_headers(client):
    def boom():
        raise RuntimeError("bug")

    app.add_api_route("/api/test-boom", boom)
    try:
        res = client.get("/api/test-boom", headers={"Origin": "http://localhost:5173"})
    finally:
        app.router.routes.pop()
    assert res.status_code == 500
    assert res.json()["detail"].startswith("Something went wrong")
    assert res.headers["access-control-allow-origin"] == "http://localhost:5173"  # so the browser can read it
