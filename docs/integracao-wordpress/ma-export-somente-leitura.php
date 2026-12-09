/**
 * MA Export (somente leitura) — integração com a nova plataforma Mentoria Aprova.
 *
 * Expõe, só para quem tem a chave secreta, a leitura das tabelas wp_ma_*,
 * dos usuários (com hash de senha, para o aluno manter a mesma senha) e dos
 * posts dos tipos ma_*. Nada aqui grava no banco.
 *
 * Chave: cabeçalho X-MA-Export-Key. Só o SHA-256 dela fica aqui; a chave em
 * si fica na variável LEGADO_EXPORT_KEY do backend novo (Render).
 * Para cortar o acesso: desative este snippet no WPCode.
 */
if ( ! defined( 'ABSPATH' ) ) { exit; }

if ( ! defined( 'MA_EXPORT_KEY_SHA256' ) ) {
	define( 'MA_EXPORT_KEY_SHA256', '855d257f215189e3ac7968495710b6915b002b29efcc346b0cee15699bacecd6' );
}

if ( ! function_exists( 'ma_export_autorizado' ) ) {
	function ma_export_autorizado( WP_REST_Request $req ) {
		$chave = (string) $req->get_header( 'x_ma_export_key' );
		if ( strlen( $chave ) < 32 ) {
			return new WP_Error( 'ma_export_forbidden', 'Acesso negado.', array( 'status' => 403 ) );
		}
		return hash_equals( MA_EXPORT_KEY_SHA256, hash( 'sha256', $chave ) )
			? true
			: new WP_Error( 'ma_export_forbidden', 'Acesso negado.', array( 'status' => 403 ) );
	}

	function ma_export_sem_cache() {
		if ( ! headers_sent() ) {
			header( 'Cache-Control: no-store, private' );
			header( 'X-LiteSpeed-Cache-Control: no-cache' );
		}
		if ( function_exists( 'do_action' ) ) { do_action( 'litespeed_control_set_nocache', 'ma-export' ); }
	}

	// Tabelas permitidas: só as wp_ma_* que existem de fato (nome validado contra o SHOW TABLES).
	function ma_export_tabelas() {
		global $wpdb;
		$like   = $wpdb->esc_like( $wpdb->prefix . 'ma_' ) . '%';
		$nomes  = $wpdb->get_col( $wpdb->prepare( 'SHOW TABLES LIKE %s', $like ) );
		$tabelas = array();
		foreach ( (array) $nomes as $nome ) {
			$curto = substr( $nome, strlen( $wpdb->prefix ) );
			$tabelas[ $curto ] = $nome;
		}
		// Vídeos do Presto Player: liga [presto_player id=N] ao vídeo do YouTube.
		$presto = $wpdb->prefix . 'presto_player_videos';
		if ( $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $presto ) ) === $presto ) {
			$tabelas['presto_player_videos'] = $presto;
		}
		return $tabelas;
	}

	function ma_export_colunas( $tabela_real ) {
		global $wpdb;
		return $wpdb->get_col( "SHOW COLUMNS FROM `" . esc_sql( $tabela_real ) . "`" );
	}

	function ma_export_limite( $req ) {
		$limite = (int) $req->get_param( 'limit' );
		return max( 1, min( 2000, $limite ? $limite : 500 ) );
	}

	add_action( 'rest_api_init', function () {
		register_rest_route( 'ma-export/v1', '/tabelas', array(
			'methods'             => 'GET',
			'permission_callback' => 'ma_export_autorizado',
			'callback'            => function () {
				global $wpdb;
				ma_export_sem_cache();
				$saida = array();
				foreach ( ma_export_tabelas() as $curto => $real ) {
					$colunas = ma_export_colunas( $real );
					$info = array(
						'tabela'  => $curto,
						'colunas' => $colunas,
						'total'   => (int) $wpdb->get_var( "SELECT COUNT(*) FROM `" . esc_sql( $real ) . "`" ),
						'max_id'  => in_array( 'id', $colunas, true ) ? (int) $wpdb->get_var( "SELECT MAX(id) FROM `" . esc_sql( $real ) . "`" ) : null,
					);
					if ( in_array( 'updated_at', $colunas, true ) ) {
						$info['max_updated_at'] = $wpdb->get_var( "SELECT MAX(updated_at) FROM `" . esc_sql( $real ) . "`" );
					}
					$saida[] = $info;
				}
				return array(
					'site'        => home_url(),
					'agora'       => current_time( 'mysql' ),
					'timezone'    => wp_timezone_string(),
					'tabelas'     => $saida,
					'usuarios'    => (int) $wpdb->get_var( "SELECT COUNT(*) FROM {$wpdb->users}" ),
				);
			},
		) );

		// Linhas de uma tabela wp_ma_*, paginadas por id (after_id) e,
		// opcionalmente, só as alteradas desde updated_since (sincronização).
		register_rest_route( 'ma-export/v1', '/tabela/(?P<nome>[a-z0-9_]+)', array(
			'methods'             => 'GET',
			'permission_callback' => 'ma_export_autorizado',
			'callback'            => function ( WP_REST_Request $req ) {
				global $wpdb;
				ma_export_sem_cache();
				$tabelas = ma_export_tabelas();
				$nome    = (string) $req['nome'];
				if ( ! isset( $tabelas[ $nome ] ) ) {
					return new WP_Error( 'ma_export_tabela', 'Tabela não encontrada.', array( 'status' => 404 ) );
				}
				$real    = $tabelas[ $nome ];
				$colunas = ma_export_colunas( $real );
				if ( ! in_array( 'id', $colunas, true ) ) {
					return new WP_Error( 'ma_export_tabela', 'Tabela sem coluna id.', array( 'status' => 400 ) );
				}
				$limite = ma_export_limite( $req );
				$apos   = max( 0, (int) $req->get_param( 'after_id' ) );
				$desde  = (string) $req->get_param( 'updated_since' );
				$where  = $wpdb->prepare( 'id > %d', $apos );
				if ( $desde !== '' && preg_match( '/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/', $desde ) ) {
					$partes = array();
					foreach ( array( 'updated_at', 'created_at' ) as $col ) {
						if ( in_array( $col, $colunas, true ) ) { $partes[] = $wpdb->prepare( "`$col` >= %s", $desde ); }
					}
					if ( $partes ) { $where .= ' AND (' . implode( ' OR ', $partes ) . ')'; }
				}
				$linhas = $wpdb->get_results( "SELECT * FROM `" . esc_sql( $real ) . "` WHERE $where ORDER BY id ASC LIMIT $limite", ARRAY_A );
				$ultimo = $linhas ? (int) end( $linhas )['id'] : $apos;
				return array( 'tabela' => $nome, 'linhas' => $linhas, 'proximo_after_id' => $ultimo, 'fim' => count( $linhas ) < $limite );
			},
		) );

		// Usuários com papel, metadados úteis e hash da senha (para manter a senha no sistema novo).
		register_rest_route( 'ma-export/v1', '/usuarios', array(
			'methods'             => 'GET',
			'permission_callback' => 'ma_export_autorizado',
			'callback'            => function ( WP_REST_Request $req ) {
				global $wpdb;
				ma_export_sem_cache();
				$limite = ma_export_limite( $req );
				$apos   = max( 0, (int) $req->get_param( 'after_id' ) );
				$linhas = $wpdb->get_results( $wpdb->prepare(
					"SELECT ID, user_login, user_email, user_pass, user_registered, display_name, user_status FROM {$wpdb->users} WHERE ID > %d ORDER BY ID ASC LIMIT %d",
					$apos, $limite
				), ARRAY_A );
				$chaves_meta = array( 'first_name', 'last_name', 'billing_phone', 'telefone', 'whatsapp', 'cpf', 'ma_telefone', 'ma_cpf', 'last_activity', 'ma_last_activity', 'ma_ultimo_acesso', 'session_tokens' );
				foreach ( $linhas as &$u ) {
					$id   = (int) $u['ID'];
					$user = get_userdata( $id );
					$u['roles'] = $user ? array_values( (array) $user->roles ) : array();
					$meta = array();
					foreach ( get_user_meta( $id ) as $k => $v ) {
						if ( $k === 'session_tokens' ) {
							$tokens = maybe_unserialize( $v[0] );
							$ultimo = 0;
							foreach ( (array) $tokens as $t ) { $ultimo = max( $ultimo, (int) ( $t['login'] ?? 0 ) ); }
							if ( $ultimo ) { $meta['ultimo_login_ts'] = $ultimo; }
							continue;
						}
						// Só metadados do próprio sistema (ma_*) e os de perfil listados; nada de chaves de plugins.
						if ( in_array( $k, $chaves_meta, true ) || strpos( $k, 'ma_' ) === 0 ) {
							$meta[ $k ] = maybe_unserialize( $v[0] );
						}
					}
					$u['meta'] = $meta;
				}
				unset( $u );
				$ultimo = $linhas ? (int) end( $linhas )['ID'] : $apos;
				return array( 'linhas' => $linhas, 'proximo_after_id' => $ultimo, 'fim' => count( $linhas ) < $limite );
			},
		) );

		// Posts dos tipos ma_* (avisos, eventos, caderno, comentários e erros de questão, recursos das metas).
		register_rest_route( 'ma-export/v1', '/posts/(?P<tipo>ma_[a-z0-9_]+)', array(
			'methods'             => 'GET',
			'permission_callback' => 'ma_export_autorizado',
			'callback'            => function ( WP_REST_Request $req ) {
				global $wpdb;
				ma_export_sem_cache();
				$tipo   = (string) $req['tipo'];
				$limite = ma_export_limite( $req );
				$apos   = max( 0, (int) $req->get_param( 'after_id' ) );
				$linhas = $wpdb->get_results( $wpdb->prepare(
					"SELECT ID, post_author, post_date, post_modified, post_title, post_content, post_excerpt, post_status, post_parent, menu_order FROM {$wpdb->posts} WHERE post_type = %s AND ID > %d ORDER BY ID ASC LIMIT %d",
					$tipo, $apos, $limite
				), ARRAY_A );
				foreach ( $linhas as &$p ) {
					$meta = array();
					foreach ( get_post_meta( (int) $p['ID'] ) as $k => $v ) {
						if ( strpos( $k, '_edit_' ) === 0 || strpos( $k, '_wp_' ) === 0 ) { continue; }
						$meta[ $k ] = maybe_unserialize( $v[0] );
					}
					$p['meta'] = $meta;
				}
				unset( $p );
				$ultimo = $linhas ? (int) end( $linhas )['ID'] : $apos;
				return array( 'tipo' => $tipo, 'linhas' => $linhas, 'proximo_after_id' => $ultimo, 'fim' => count( $linhas ) < $limite );
			},
		) );

		// URLs das imagens (imagem_id das mentorias/disciplinas/carreiras).
		register_rest_route( 'ma-export/v1', '/midias', array(
			'methods'             => 'GET',
			'permission_callback' => 'ma_export_autorizado',
			'callback'            => function ( WP_REST_Request $req ) {
				ma_export_sem_cache();
				$ids   = array_filter( array_map( 'intval', explode( ',', (string) $req->get_param( 'ids' ) ) ) );
				$saida = array();
				foreach ( array_slice( $ids, 0, 500 ) as $id ) {
					$url = wp_get_attachment_url( $id );
					if ( $url ) { $saida[ $id ] = $url; }
				}
				return $saida;
			},
		) );
	} );
}
