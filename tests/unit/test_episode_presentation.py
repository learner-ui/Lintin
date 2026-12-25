from podcast_news_lab.presentation import sanitize_show_notes


def test_publisher_link_after_sentence_punctuation_preserves_label_and_stop() -> None:
    result = sanitize_show_notes("<p>和图拉斯一起，就酱创造。（https://sourl.co/6wDGWR）</p>")
    assert ">就酱创造</a>。" in result
    assert ">https://sourl.co/6wDGWR</a>" not in result
    assert 'href="https://sourl.co/6wDGWR"' in result
    assert sanitize_show_notes('<a href="https://example.com">原始标题。</a>') == (
        '<p><a href="https://example.com" target="_blank" rel="noreferrer noopener">'
        "原始标题。</a></p>"
    )


def test_show_notes_html_preserves_structure_and_removes_unsafe_markup() -> None:
    source = """
    <p style="color:red" onclick="alert(1)">第一段 <strong>重点</strong>
    欢迎投稿（https://example.com/path），然后继续阅读。</p>
    <p>工作地点北京，详细岗位信息</p>
    <p>与申请方式，请点击链接（https://example.com/jobs）。</p>
    <script>window.bad = true</script>
    <ul class="feed-list"><li>项目一</li></ul>
    <a href="javascript:alert(1)">危险链接</a>
    <a href="https://safe.example/item" style="color:red">安全链接</a>
    <p>扫码添加声小音企业微信�并发送「早咖啡」。</p>
    <p><br><img src="https://cdn.example/promo.png" alt="节目海报"
    style="width:99px" onerror="alert(1)"><br></p>
    <img src="javascript:alert(1)" alt="危险图片">
    <p>- 第一条说明</p>
    <p>- 第二条说明</p>
    <p>- 第三条说明</p>
    """

    result = sanitize_show_notes(source)

    assert "<p>" in result
    assert "<strong>重点</strong>" in result
    assert "<ul><li>项目一</li></ul>" in result
    assert (
        '<a href="https://example.com/path" target="_blank" rel="noreferrer noopener">欢迎投稿</a>'
        in result
    )
    assert ">https://example.com/path</a>" not in result
    assert ">详细岗位信息与申请方式，请点击链接</a>" in result
    assert "详细岗位信息</p><p>" not in result
    assert 'href="https://safe.example/item"' in result
    assert "危险链接" in result
    assert "script" not in result
    assert "window.bad" not in result
    assert "javascript:" not in result
    assert "style=" not in result
    assert "onclick" not in result
    assert '<img src="https://cdn.example/promo.png" alt="节目海报"' in result
    assert 'loading="eager" decoding="async" referrerpolicy="no-referrer"' in result
    assert 'src="javascript:' not in result
    assert "企业微信👇并发送" in result
    assert "�" not in result
    assert "<p><img" not in result
    assert "<ul><li>第一条说明</li><li>第二条说明</li><li>第三条说明</li></ul>" in result


def test_show_notes_plain_text_preserves_youtube_blank_line_paragraphs() -> None:
    result = sanitize_show_notes(
        "My mission is simple: make useful videos available everywhere.\n\n"
        "My team and I are building a place where curious people belong."
    )

    assert result == (
        "<p>My mission is simple: make useful videos available everywhere.</p>"
        "<p>My team and I are building a place where curious people belong.</p>"
    )


def test_show_notes_drops_feed_spacer_breaks_but_keeps_content_line_breaks() -> None:
    result = sanitize_show_notes(
        "<p>第一段</p><span><br></span><p>图注<br>第二行</p><span><br></span><br><span><br></span>"
    )

    assert result.count("<br>") == 1
    assert "<p>图注<br>第二行</p>" in result
    assert not result.endswith("<br>")
    assert "</p><br>" not in result


def test_show_notes_plain_html_breaks_remain_when_there_are_no_block_elements() -> None:
    result = sanitize_show_notes("第一行<br>第二行<br><br>第三段")

    assert result == "<p>第一行<br>第二行</p><p>第三段</p>"


def test_show_notes_upgrades_only_verified_http_image_hosts() -> None:
    result = sanitize_show_notes(
        '<img src="http://imagev2.xmcdn.com/storages/source.png?size=large&amp;v=2" '
        'alt="源图">'
        '<img src="https://safe.example/kept.png" alt="安全图">'
        '<img src="http://unknown.example/removed.png" alt="未知主机">'
        '<img src="http://imagev2.xmcdn.com.evil.test/spoof.png" alt="伪造主机">'
        '<img src="http://user@imagev2.xmcdn.com/credentials.png" alt="凭据">'
        '<img src="http://imagev2.xmcdn.com:8080/wrong-port.png" alt="异常端口">'
        '<img src="/relative.png" alt="相对地址">'
        '<img src="data:image/png;base64,AAAA" alt="内联数据">'
    )

    assert (
        '<img src="https://imagev2.xmcdn.com/storages/source.png?size=large&amp;v=2" '
        'alt="源图" loading="eager" decoding="async" referrerpolicy="no-referrer">' in result
    )
    assert 'src="https://safe.example/kept.png"' in result
    assert "http://" not in result
    assert "unknown.example" not in result
    assert "evil.test" not in result
    assert "credentials.png" not in result
    assert "wrong-port.png" not in result
    assert "relative.png" not in result
    assert "data:image" not in result
