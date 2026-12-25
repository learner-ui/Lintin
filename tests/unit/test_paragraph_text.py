from podcast_news_lab.presentation import paragraph_text


def test_paragraphs_list_items_and_breaks_become_lines():
    assert paragraph_text("<p>第一段</p><p>第二段<br>换行</p><ol><li>一</li><li>二</li></ol>") == (
        "第一段\n第二段\n换行\n一\n二"
    )


def test_inline_markup_adds_no_spaces_and_plain_text_keeps_its_lines():
    inline = "每天<b>早</b>咖啡，<a href='#'>Hello</a> world"
    assert paragraph_text(inline) == "每天早咖啡，Hello world"
    assert paragraph_text("第一行\n\n  第二行  有  空格\n") == "第一行\n第二行 有 空格"
    assert paragraph_text(None) == "" and paragraph_text("&lt;p&gt;转义&lt;/p&gt;") == "转义"
